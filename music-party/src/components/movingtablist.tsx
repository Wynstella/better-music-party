import { Tab, TabList, usePrefersReducedMotion, useTabsContext } from '@chakra-ui/react';
import { motion } from 'framer-motion';
import { ReactNode, useId } from 'react';

export function MovingTabList({ labels, underline, fill }: { labels: ReactNode[]; underline?: boolean; fill?: boolean }) {
  const { selectedIndex } = useTabsContext();
  const group = useId();
  const reduced = usePrefersReducedMotion();
  return <TabList className={`moving-tabs ${underline ? 'underline-tabs' : 'segmented-tabs'}`}
    w={fill ? 'full' : 'fit-content'} maxW="full" mb={fill ? 0 : 5}>
    {labels.map((label, i) => <Tab key={i} flex={fill ? 1 : undefined} fontSize="sm" px={fill ? 2 : 3} position="relative">
      {selectedIndex === i && (reduced ? <span className="tab-mark" aria-hidden /> :
        <motion.span aria-hidden className="tab-mark" layoutId={group} initial={false}
          transition={{ type: 'tween', duration: .22, ease: [.22, 1, .36, 1] }} />)}
      <span className="tab-label">{label}</span>
    </Tab>)}
  </TabList>;
}
