import { Box, Flex, Image, Text } from '@chakra-ui/react';
import { PlayedSong } from '../api/musichub';
import { OpenCatalog, SongMetadata } from './songrows';
import { FavoriteSongButton } from './songfavorites';

export function PlaybackHistory({ history, onOpen }: { history: PlayedSong[]; onOpen: OpenCatalog }) {
  return <Box>
    <Flex justify="space-between" gap={2} mb={3}><Text fontSize="sm" fontWeight="600">今日已播</Text><Text fontSize="xs" color="gray.500">{history.length} 首</Text></Flex>
    {!history.length && <Box className="empty-state" py={10}><Text fontSize="3xl" color="teal.400">♫</Text>
      <Text mt={2} fontSize="sm">今天还没有已播歌曲</Text></Box>}
    {history.map(entry => <Flex key={entry.playbackId} data-playback-id={entry.playbackId} className="song-row" align="center" gap={2} py={3}>
      <Image src={entry.music.coverUrl || undefined} fallback={<Box className="cover-placeholder" boxSize="42px">♪</Box>}
        boxSize="42px" flexShrink={0} objectFit="cover" borderRadius="9px" alt="" loading="lazy" />
      <Box flex={1} minW={0}>
        <Text fontSize="sm" fontWeight="600" noOfLines={1} title={entry.music.name}>{entry.music.name}</Text>
        <Box fontSize="xs" color="gray.500" className="song-metadata" overflowWrap="anywhere"><SongMetadata music={entry.music} onOpen={onOpen} /></Box>
        <Text fontSize="xs" color="gray.500" mt={1} noOfLines={1} title={new Date(entry.playedAt).toLocaleString()}>{entry.enqueuerName} 点播</Text>
      </Box>
      {entry.serviceName === 'NeteaseCloudMusic' && <FavoriteSongButton id={entry.music.id} name={entry.music.name} />}
    </Flex>)}
  </Box>;
}
