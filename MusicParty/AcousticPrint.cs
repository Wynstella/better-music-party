using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Numerics;

namespace MusicParty;

// A local comparison descriptor, not a worldwide track ID. Changes in adjacent
// frequency bands survive gain and lossy re-encoding. Skip weak differences so
// that noise in quiet bands cannot dominate the similarity score.
internal static class AcousticPrint
{
    private const int SampleRate = 8000;
    private const int MaxSeconds = 12;
    private const int MinSeconds = 4;
    private const int MaxSamples = SampleRate * MaxSeconds;
    private const int MinSamples = SampleRate * MinSeconds;

    private const int FftSize = 1024;
    private const int HopSize = 256;
    private const int DeltaFrames = 2;
    private const int MaxRawFrames = (MaxSamples - FftSize) / HopSize + 1;
    private const int MaxHashFrames = MaxRawFrames - DeltaFrames;

    private const int HashBits = 32;
    private const int BandCount = HashBits + 1;
    private const double MinFreqHz = 180.0;
    private const double MaxFreqHz = 3600.0;

    private const double MinSignalRms = 64.0;
    private const double ActiveFrameRmsThreshold = 0.08;
    private const double RelativeBandFloor = 0.002;
    private const double AbsoluteEnergyFloor = 1e-8;

    private const int MinActiveFrames = 24;
    private const double MinOverlapFraction = 0.40;
    private const double MaxShiftSeconds = 1.5;

    private const int HeaderSize = 12;
    private const byte FormatVersion = 2;
    private const byte Magic0 = (byte)'M';
    private const byte Magic1 = (byte)'P';
    private const byte Magic2 = (byte)'F';

    private static readonly double[] HannWindow;
    private static readonly int[] BitReverse;
    private static readonly double[] CosTable;
    private static readonly double[] SinTable;
    private static readonly BandFilter[] Filters;

    static AcousticPrint()
    {
        HannWindow = new double[FftSize];
        for (int n = 0; n < FftSize; n++)
        {
            HannWindow[n] = 0.5 * (1.0 - Math.Cos(2.0 * Math.PI * n / (FftSize - 1)));
        }

        int bits = 0;
        for (int t = FftSize; t > 1; t >>= 1)
        {
            bits++;
        }

        BitReverse = new int[FftSize];
        for (int i = 0; i < FftSize; i++)
        {
            int r = 0;
            int v = i;
            for (int b = 0; b < bits; b++)
            {
                r = (r << 1) | (v & 1);
                v >>= 1;
            }

            BitReverse[i] = r;
        }

        int half = FftSize >> 1;
        CosTable = new double[half];
        SinTable = new double[half];
        for (int k = 0; k < half; k++)
        {
            double angle = -2.0 * Math.PI * k / FftSize;
            CosTable[k] = Math.Cos(angle);
            SinTable[k] = Math.Sin(angle);
        }

        Filters = BuildFilterBank();
    }

    internal static byte[] Make(short[] pcm)
    {
        if (pcm is null || pcm.Length < MinSamples)
        {
            return Array.Empty<byte>();
        }

        int sampleCount = pcm.Length > MaxSamples ? MaxSamples : pcm.Length;

        double sum = 0.0;
        for (int i = 0; i < sampleCount; i++)
        {
            sum += pcm[i];
        }

        double mean = sum / sampleCount;

        double sumSq = 0.0;
        for (int i = 0; i < sampleCount; i++)
        {
            double centered = pcm[i] - mean;
            sumSq += centered * centered;
        }

        double rms = Math.Sqrt(sumSq / sampleCount);
        if (rms < MinSignalRms || double.IsNaN(rms) || double.IsInfinity(rms))
        {
            return Array.Empty<byte>();
        }

        double invRms = 1.0 / rms;
        int rawFrameCount = (sampleCount - FftSize) / HopSize + 1;
        if (rawFrameCount <= DeltaFrames)
        {
            return Array.Empty<byte>();
        }

        int hashFrameCount = rawFrameCount - DeltaFrames;
        double[] re = new double[FftSize];
        double[] im = new double[FftSize];
        double[] bandEnergies = new double[BandCount];
        double[] logBands = new double[rawFrameCount * BandCount];
        bool[] frameActive = new bool[rawFrameCount];
        double normPowerScale = 1.0 / ((double)FftSize * FftSize);

        for (int frame = 0; frame < rawFrameCount; frame++)
        {
            int offset = frame * HopSize;
            double frameSumSq = 0.0;
            for (int n = 0; n < FftSize; n++)
            {
                double sample = (pcm[offset + n] - mean) * invRms;
                frameSumSq += sample * sample;
                re[n] = sample * HannWindow[n];
                im[n] = 0.0;
            }

            double frameRms = Math.Sqrt(frameSumSq / FftSize);
            frameActive[frame] = frameRms >= ActiveFrameRmsThreshold;

            FftInPlace(re, im);

            double meanBandEnergy = 0.0;
            for (int b = 0; b < BandCount; b++)
            {
                BandFilter filter = Filters[b];
                double energy = 0.0;
                double[] weights = filter.Weights;
                int startBin = filter.StartBin;
                for (int w = 0; w < weights.Length; w++)
                {
                    int bin = startBin + w;
                    double power = (re[bin] * re[bin] + im[bin] * im[bin]) * normPowerScale;
                    energy += power * weights[w];
                }

                bandEnergies[b] = energy;
                meanBandEnergy += energy;
            }

            meanBandEnergy /= BandCount;
            double floor = AbsoluteEnergyFloor + RelativeBandFloor * meanBandEnergy;
            int rowBase = frame * BandCount;
            for (int b = 0; b < BandCount; b++)
            {
                logBands[rowBase + b] = Math.Log(bandEnergies[b] + floor);
            }
        }

        int maskLength = (hashFrameCount + 7) >> 3;
        byte[] output = new byte[HeaderSize + maskLength + hashFrameCount * 8];
        int maskOffset = HeaderSize;
        int hashOffset = HeaderSize + maskLength;

        ushort activeHashCount = 0;
        Span<byte> outSpan = output;

        for (int h = 0; h < hashFrameCount; h++)
        {
            int prevFrame = h;
            int currFrame = h + DeltaFrames;
            if (frameActive[currFrame] && frameActive[prevFrame])
            {
                output[maskOffset + (h >> 3)] |= (byte)(1 << (h & 7));
                activeHashCount++;
            }

            int currBase = currFrame * BandCount;
            int prevBase = prevFrame * BandCount;
            uint bits = 0, stable = 0;
            for (int b = 0; b < HashBits; b++)
            {
                double diff = (logBands[currBase + b] - logBands[currBase + b + 1])
                            - (logBands[prevBase + b] - logBands[prevBase + b + 1]);
                if (Math.Abs(diff) > .42) stable |= 1u << b;
                if (diff > 0.0)
                {
                    bits |= 1u << b;
                }
            }

            BinaryPrimitives.WriteUInt32LittleEndian(outSpan.Slice(hashOffset + h * 8, 4), bits);
            BinaryPrimitives.WriteUInt32LittleEndian(outSpan.Slice(hashOffset + h * 8 + 4, 4), stable);
        }

        if (activeHashCount < MinActiveFrames)
        {
            return Array.Empty<byte>();
        }

        output[0] = Magic0;
        output[1] = Magic1;
        output[2] = Magic2;
        output[3] = FormatVersion;
        BinaryPrimitives.WriteUInt16LittleEndian(outSpan.Slice(4, 2), (ushort)hashFrameCount);
        BinaryPrimitives.WriteUInt16LittleEndian(outSpan.Slice(6, 2), activeHashCount);
        BinaryPrimitives.WriteUInt16LittleEndian(outSpan.Slice(8, 2), HopSize);
        BinaryPrimitives.WriteUInt16LittleEndian(outSpan.Slice(10, 2), 0);

        return output;
    }

    internal static double Similarity(byte[] a, byte[] b)
    {
        if (!TryParse(a, out int countA, out int activeCountA, out int maskOffA, out int hashOffA) ||
            !TryParse(b, out int countB, out int activeCountB, out int maskOffB, out int hashOffB))
        {
            return 0.0;
        }

        Span<uint> hashesA = stackalloc uint[countA];
        Span<uint> hashesB = stackalloc uint[countB];
        Span<uint> activeA = stackalloc uint[countA];
        Span<uint> activeB = stackalloc uint[countB];

        Decode(a, countA, maskOffA, hashOffA, hashesA, activeA);
        Decode(b, countB, maskOffB, hashOffB, hashesB, activeB);

        int maxLag = (int)Math.Ceiling(MaxShiftSeconds * SampleRate / HopSize);
        int minOverlap = Math.Max(
            MinActiveFrames,
            (int)(Math.Min(activeCountA, activeCountB) * MinOverlapFraction));

        double bestAgreement = 0.0;
        bool foundValidLag = false;

        for (int lag = -maxLag; lag <= maxLag; lag++)
        {
            int iStart = lag < 0 ? -lag : 0;
            int iEnd = Math.Min(countA, countB - lag);
            if (iStart >= iEnd)
            {
                continue;
            }

            int activePairs = 0;
            long matchingBits = 0, totalBits = 0;
            for (int i = iStart; i < iEnd; i++)
            {
                int j = i + lag;
                uint mask = activeA[i] & activeB[j];
                if (mask == 0)
                {
                    continue;
                }

                activePairs++;
                int bits = BitOperations.PopCount(mask);
                totalBits += bits;
                matchingBits += bits - BitOperations.PopCount((hashesA[i] ^ hashesB[j]) & mask);
            }

            if (activePairs < minOverlap || totalBits < Math.Max(280, minOverlap * 3))
            {
                continue;
            }

            double agreement = (double)matchingBits / totalBits;
            if (!foundValidLag || agreement > bestAgreement)
            {
                bestAgreement = agreement;
                foundValidLag = true;
            }
        }

        if (!foundValidLag)
        {
            return 0.0;
        }

        double normalized = (bestAgreement - 0.5) * 2.0;
        return Math.Clamp(normalized, 0.0, 1.0);
    }

    private static bool TryParse(
        byte[]? data,
        out int frameCount,
        out int activeCount,
        out int maskOffset,
        out int hashOffset)
    {
        frameCount = 0;
        activeCount = 0;
        maskOffset = 0;
        hashOffset = 0;

        if (data is null || data.Length < HeaderSize)
        {
            return false;
        }

        if (data[0] != Magic0 || data[1] != Magic1 || data[2] != Magic2 || data[3] != FormatVersion)
        {
            return false;
        }

        ReadOnlySpan<byte> span = data;
        ushort parsedFrames = BinaryPrimitives.ReadUInt16LittleEndian(span.Slice(4, 2));
        ushort parsedActive = BinaryPrimitives.ReadUInt16LittleEndian(span.Slice(6, 2));
        ushort parsedHop = BinaryPrimitives.ReadUInt16LittleEndian(span.Slice(8, 2));
        ushort reserved = BinaryPrimitives.ReadUInt16LittleEndian(span.Slice(10, 2));

        if (reserved != 0 ||
            parsedHop != HopSize ||
            parsedFrames < MinActiveFrames ||
            parsedFrames > MaxHashFrames ||
            parsedActive < MinActiveFrames ||
            parsedActive > parsedFrames)
        {
            return false;
        }

        int maskLength = (parsedFrames + 7) >> 3;
        long expectedLength = HeaderSize + (long)maskLength + (long)parsedFrames * 8L;
        if (data.Length != expectedLength)
        {
            return false;
        }

        frameCount = parsedFrames;
        activeCount = parsedActive;
        maskOffset = HeaderSize;
        hashOffset = HeaderSize + maskLength;
        return true;
    }

    private static void Decode(
        byte[] data,
        int count,
        int maskOffset,
        int hashOffset,
        Span<uint> hashes,
        Span<uint> active)
    {
        ReadOnlySpan<byte> span = data;
        int countedActive = 0;
        for (int i = 0; i < count; i++)
        {
            bool isActive = (data[maskOffset + (i >> 3)] & (1 << (i & 7))) != 0;
            active[i] = isActive ? BinaryPrimitives.ReadUInt32LittleEndian(span.Slice(hashOffset + i * 8 + 4, 4)) : 0;
            if (isActive)
            {
                countedActive++;
            }

            hashes[i] = BinaryPrimitives.ReadUInt32LittleEndian(span.Slice(hashOffset + i * 8, 4));
        }

        if (countedActive < MinActiveFrames)
        {
            active.Clear();
        }
    }

    private static BandFilter[] BuildFilterBank()
    {
        double[] edges = new double[BandCount + 2];
        double ratio = Math.Pow(MaxFreqHz / MinFreqHz, 1.0 / (BandCount + 1));
        double freq = MinFreqHz;
        for (int i = 0; i < edges.Length; i++)
        {
            edges[i] = freq;
            freq *= ratio;
        }

        double binHz = (double)SampleRate / FftSize;
        int maxBin = FftSize >> 1;
        BandFilter[] filters = new BandFilter[BandCount];

        for (int b = 0; b < BandCount; b++)
        {
            double left = edges[b];
            double center = edges[b + 1];
            double right = edges[b + 2];

            int startBin = Math.Max(1, (int)Math.Floor(left / binHz));
            int endBin = Math.Min(maxBin, (int)Math.Ceiling(right / binHz));

            List<double> weights = new List<double>(Math.Max(1, endBin - startBin + 1));
            int firstNonZero = -1;
            int lastNonZero = -1;
            double sum = 0.0;

            for (int k = startBin; k <= endBin; k++)
            {
                double f = k * binHz;
                double w = 0.0;
                if (f > left && f < right)
                {
                    if (f <= center)
                    {
                        w = (f - left) / (center - left);
                    }
                    else
                    {
                        w = (right - f) / (right - center);
                    }
                }

                if (w > 0.0)
                {
                    if (firstNonZero < 0)
                    {
                        firstNonZero = k;
                    }

                    lastNonZero = k;
                    sum += w;
                }

                if (firstNonZero >= 0)
                {
                    weights.Add(w);
                }
            }

            if (firstNonZero < 0 || sum <= 0.0)
            {
                filters[b] = new BandFilter(1, Array.Empty<double>());
                continue;
            }

            int trimmedLength = lastNonZero - firstNonZero + 1;
            double[] normalized = new double[trimmedLength];
            double invSum = 1.0 / sum;
            for (int i = 0; i < trimmedLength; i++)
            {
                normalized[i] = weights[i] * invSum;
            }

            filters[b] = new BandFilter(firstNonZero, normalized);
        }

        return filters;
    }

    private static void FftInPlace(double[] re, double[] im)
    {
        int n = FftSize;
        for (int i = 0; i < n; i++)
        {
            int j = BitReverse[i];
            if (j > i)
            {
                double tr = re[i];
                re[i] = re[j];
                re[j] = tr;

                double ti = im[i];
                im[i] = im[j];
                im[j] = ti;
            }
        }

        for (int len = 2; len <= n; len <<= 1)
        {
            int half = len >> 1;
            int step = n / len;
            for (int offset = 0; offset < n; offset += len)
            {
                for (int k = 0; k < half; k++)
                {
                    int tw = k * step;
                    double wr = CosTable[tw];
                    double wi = SinTable[tw];

                    int i0 = offset + k;
                    int i1 = i0 + half;

                    double tr = wr * re[i1] - wi * im[i1];
                    double ti = wr * im[i1] + wi * re[i1];

                    re[i1] = re[i0] - tr;
                    im[i1] = im[i0] - ti;
                    re[i0] += tr;
                    im[i0] += ti;
                }
            }
        }
    }

    private readonly struct BandFilter
    {
        public BandFilter(int startBin, double[] weights)
        {
            StartBin = startBin;
            Weights = weights;
        }

        public int StartBin { get; }
        public double[] Weights { get; }
    }
}
