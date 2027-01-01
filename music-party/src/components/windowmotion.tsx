import {
  DrawerContent as ChakraDrawerContent, DrawerContentProps, ModalContent as ChakraModalContent,
  ModalContentProps, ModalOverlay as ChakraOverlay, ModalOverlayProps, useDrawerContext, useModalContext, usePrefersReducedMotion,
} from '@chakra-ui/react';
import { MotionProps, Target, usePresence } from 'framer-motion';
import type { CatalogOrigin } from './catalogmotion';
import { TriggerOrigin, useTriggerReveal } from './triggerreveal';

export function useWindowMotion(from: Target, to: Target): MotionProps {
  const reduced = usePrefersReducedMotion({ ssr: false });
  if (reduced) {
    const still = { ...to, transition: { duration: 0 } };
    return { initial: false, animate: still, exit: still };
  }
  return {
    initial: from,
    animate: { ...to, transition: { duration: 0.29, ease: [0.22, 1, 0.36, 1] } },
    exit: { ...from, transition: { duration: 0.20, ease: 'easeIn' } },
  };
}

// The Web Animations timeline owns both transform and opacity, including
// interrupted exits. Do not start a second, constant-opacity Framer tween.
const panelMotion:MotionProps={initial:false,animate:{opacity:1,transition:{duration:0}},exit:{opacity:1,transition:{duration:0}}};
export function ModalContent({ origin, coverOrigin, ...props }: ModalContentProps & { origin?: TriggerOrigin;coverOrigin?:CatalogOrigin }) {
  const { isOpen } = useModalContext();
  const [present,remove] = usePresence();
  const ref = useTriggerReveal(isOpen && present, origin, remove ?? undefined,coverOrigin);
  const motion = panelMotion;
  return <ChakraModalContent ref={ref} containerProps={{zIndex:1551}} {...props} motionProps={motion} />;
}

export function DrawerContent({ origin, ...props }: DrawerContentProps & { origin?: TriggerOrigin }) {
  const { placement } = useDrawerContext();
  const { isOpen } = useModalContext();
  const [present,remove] = usePresence();
  const ref = useTriggerReveal(isOpen && present, origin, remove ?? undefined);
  const motion = useWindowMotion(origin ? { opacity: 1 } : { x: placement === 'left' ? '-100%' : '100%' }, origin ? { opacity: 1 } : { x: '0%' });
  return <ChakraDrawerContent ref={ref} containerProps={{zIndex:1551}} {...props} motionProps={motion} />;
}

export function WindowOverlay(props: ModalOverlayProps) {
  const motion = useWindowMotion({ opacity: 0 }, { opacity: 1 });
  return <ChakraOverlay zIndex={1550} {...props} motionProps={motion} />;
}
