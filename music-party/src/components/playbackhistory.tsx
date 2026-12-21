import { openSong } from './studio';
import { Box, Flex, Image, Text } from '@chakra-ui/react';
import { PlayedSong } from '../api/musichub';
import { OpenCatalog, SongMetadata, OrderButton } from './songrows';
import { FavoriteSongButton } from './songfavorites';

export function PlaybackHistory({ replay, history, onOpen }: { replay:(id:string)=>Promise<void>; history: PlayedSong[]; onOpen: OpenCatalog }) {
  return <Box>
    {!history.length && <Box className="empty-state" py={10}><Text fontSize="3xl" color="teal.400">♫</Text>
      <Text mt={2} fontSize="sm">今天还没有已播歌曲</Text></Box>}
    {history.map(entry => <Flex key={entry.playbackId} data-playback-id={entry.playbackId} className="song-row history-row" align="center" gap={2} py={3}>
      <Image src={entry.music.coverUrl || undefined} fallback={<Box className="cover-placeholder" boxSize="42px">♪</Box>}
        boxSize="42px" flexShrink={0} objectFit="cover" borderRadius="9px" alt="" loading="lazy" />
      <Box flex={1} minW={0}>
        <Text fontSize="sm" fontWeight="600" noOfLines={1} title={entry.music.name}>{entry.serviceName==='NeteaseCloudMusic'?<button className="mp-song" onClick={e=>openSong(entry.music.id,entry.music,e.currentTarget)}>{entry.music.name}</button>:entry.music.name}</Text>
        <Box fontSize="xs" color="gray.500" className="song-metadata" overflowWrap="anywhere"><SongMetadata music={entry.music} onOpen={onOpen} /></Box>
      </Box>
      <Text className="ordered-by" fontSize="xs" color="gray.500" mt={1} noOfLines={1} title={new Date(entry.playedAt).toLocaleString()}>{entry.enqueuerName}</Text>
      <div className="history-tools">
      {entry.serviceName === 'NeteaseCloudMusic' && <OrderButton song={entry.music} enqueue={replay} />}
      {entry.serviceName === 'NeteaseCloudMusic' && <FavoriteSongButton id={entry.music.id} name={entry.music.name} />}
      </div>
    </Flex>)}
  </Box>;
}
