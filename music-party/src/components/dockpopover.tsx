import {
  Popover, PopoverBody, PopoverCloseButton, PopoverContent, PopoverHeader, PopoverProps, PopoverTrigger,
  Portal, useMergeRefs, useOutsideClick, usePrefersReducedMotion,
} from '@chakra-ui/react';
import { cloneElement, ReactElement, ReactNode, useEffect, useRef } from 'react';
import { useTriggerReveal } from './triggerreveal';

export type DockPopoverState = Required<Pick<PopoverProps, 'isOpen' | 'onOpen' | 'onClose'>>;

export function DockPopover({ cover, state, trigger, title, children, placement = 'top-end', width = '600px', centered = false, persistent = false }: {
  cover?: string;
  state: DockPopoverState;
  trigger: ReactElement;
  title: string;
  children: ReactNode;
  placement?: 'top-start' | 'top-end';
  width?: string;
  centered?: boolean;
  persistent?: boolean;
}) {
  const reduced = usePrefersReducedMotion();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useTriggerReveal(state.isOpen, triggerRef);
  const contentRef = useRef<HTMLDivElement>(null);
  const contentRefs = useMergeRefs(contentRef, panelRef);

  useOutsideClick({
    enabled: persistent && state.isOpen,
    ref: contentRef,
    handler: (event) => {
      const target = event.target as Node | null;
      if (!target || document.querySelector('.chakra-modal__content')) return;
      if (triggerRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.chakra-toast, [id^="chakra-toast-manager"]')) return;
      state.onClose();
    },
  });

  const { isOpen, onClose } = state;
  useEffect(() => {
    if (!persistent || !isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('.chakra-modal__content') || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [persistent, isOpen, onClose]);

  return (
    <Popover
      {...state}
      closeOnBlur={!persistent}
      closeOnEsc={!persistent}
      placement={placement}
      strategy="fixed"
      gutter={centered ? 0 : 12}
      modifiers={[{ name: 'preventOverflow', options: { padding: 12 } }]}
      flip={false}
      isLazy
      lazyBehavior="keepMounted"
    >
      <PopoverTrigger>{cloneElement(trigger, { ref: triggerRef })}</PopoverTrigger>
      <Portal>
        {centered && (
          <div
            className="room-discovery-backdrop"
            aria-hidden="true"
            data-open={state.isOpen}
            data-dock-persistent={persistent || undefined}
          />
        )}
        <PopoverContent
          ref={contentRefs}
          className="room-dock-popover"
          data-surface="dock"
          data-centered={centered}
          data-dock-persistent={persistent || undefined}
          data-open={state.isOpen}
          w={width}
          maxW="calc(100vw - 24px)"
          aria-hidden={!state.isOpen || undefined}
          rootProps={{
            ...{
              'data-room-center': centered,
              'data-open': state.isOpen,
              'data-dock-persistent': persistent || undefined,
            },
            zIndex: 'popover',
            pointerEvents: state.isOpen ? 'auto' : 'none',
          }}
          motionProps={{ variants: {
            enter: {
              opacity: 1,
              transition: { duration: reduced ? 0 : .32, ease: [.22, 1, .36, 1] },
            },
            exit: {
              opacity: 1,
              transition: { duration: reduced ? 0 : .23, ease: 'easeIn' },
            },
          } }}
        >
          {cover && state.isOpen && <div className="sleeve-tone" aria-hidden="true" style={{backgroundImage:'url('+JSON.stringify(cover)+')'}}/>}
          <PopoverHeader className="room-popover-heading" pr={11}>{title}</PopoverHeader>
          <PopoverBody className="room-popover-body soft-scroll">
            {children}
          </PopoverBody>
          <PopoverCloseButton size="md" top={3} right={4} className="room-popover-close" aria-label={`关闭${title}`} />
        </PopoverContent>
      </Portal>
    </Popover>
  );
}
