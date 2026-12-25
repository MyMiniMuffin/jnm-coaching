import { useLayoutEffect } from 'react';
import { isDuoDevice } from './shellMode';

// Keep an anchored menu clear of the header, keyboard and fixed actions.
export const useDuoMenu = (ref, open) => {
    useLayoutEffect(() => {
        if (!open || !isDuoDevice()) return;
        const anchor = ref.current;
        const menu = anchor?.querySelector('[role="menu"]');
        if (!menu) return;
        const viewport = window.visualViewport;
        const place = () => {
            const bounds = anchor.getBoundingClientRect();
            const top = Math.max(viewport?.offsetTop ?? 0,
                document.querySelector('.app-header')?.getBoundingClientRect().bottom ?? 0);
            const bottom = Math.min(
                (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight),
                document.querySelector('.plan-save-bar')?.getBoundingClientRect().top ?? Infinity,
                document.querySelector('.mobile-bottom-nav')?.getBoundingClientRect().top || Infinity
            );
            const above = bounds.top - top - 8;
            const below = bottom - bounds.bottom - 8;
            const flip = below < menu.scrollHeight + 2 && above > below;
            menu.style.insetBlock = flip ? 'auto calc(100% + 4px)' : 'calc(100% + 4px) auto';
            menu.style.marginBlock = '0';
            menu.style.maxHeight = Math.max(48, flip ? above : below) + 'px';
            menu.style.overflowY = 'auto';
        };
        place();
        window.addEventListener('scroll', place);
        window.addEventListener('resize', place);
        viewport?.addEventListener('resize', place);
        viewport?.addEventListener('scroll', place);
        return () => {
            window.removeEventListener('scroll', place);
            window.removeEventListener('resize', place);
            viewport?.removeEventListener('resize', place);
            viewport?.removeEventListener('scroll', place);
        };
    }, [ref, open]);
};
