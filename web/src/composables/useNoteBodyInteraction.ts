import type { AttachmentDescriptor, Thing } from '../api/client';
import type { LightboxImage } from '../components/ImageLightbox.vue';
import { collectImages } from '../utils/attachments';
import { isImageAttachment } from '../utils/markdown';

export function useNoteBodyInteraction(options: {
  canEdit: () => boolean;
  hasImageClickListener: () => boolean;
  attachmentUrl: (attachment: AttachmentDescriptor) => string;
  getThing: () => Thing;
  getBody: () => HTMLElement | null;
  onImageClick: (images: LightboxImage[], index: number) => void;
  onTask?: (checkbox: HTMLInputElement, index: number) => Promise<void>;
  onTag: (tag: string) => void;
  onWikilink: (target: string) => void;
}) {
  function isPlainClick(event: MouseEvent) {
    return !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0;
  }

  function openLightbox(src: string) {
    const images = collectImages(options.getThing(), options.getBody());
    if (images.length === 0) return;
    const index = images.findIndex((img) => img.src === src);
    options.onImageClick(images, index >= 0 ? index : 0);
  }

  function handleAttachmentClick(event: MouseEvent, attachment: AttachmentDescriptor) {
    if (options.hasImageClickListener() && isImageAttachment(attachment) && isPlainClick(event)) {
      event.preventDefault();
      openLightbox(options.attachmentUrl(attachment));
    }
  }

  async function handleBodyClick(event: MouseEvent) {
    if (!isPlainClick(event)) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const checkbox = target.closest<HTMLInputElement>('.task-list-item-checkbox');
    if (checkbox) {
      event.stopPropagation();
      if (!options.canEdit()) {
        event.preventDefault();
        return;
      }
      const rawIndex = checkbox.dataset.taskIndex;
      if (rawIndex === undefined) return;
      const index = parseInt(rawIndex, 10);
      if (isNaN(index)) return;
      await options.onTask?.(checkbox, index);
      return;
    }

    const image = target.closest('img');
    if (image && options.hasImageClickListener() && !image.closest('a')) {
      event.preventDefault();
      event.stopPropagation();
      openLightbox(image.getAttribute('src') || '');
      return;
    }

    const anchor = target.closest('a');
    if (!anchor) return;
    if (anchor.classList.contains('wikilink') || anchor.dataset.wikilink) {
      event.preventDefault();
      const query = anchor.dataset.wikilink || anchor.textContent?.trim() || '';
      if (query) options.onWikilink(query);
      return;
    }
    const href = anchor.getAttribute('href') || '';
    if (href.startsWith('#search?#')) {
      event.preventDefault();
      let tag: string;
      try {
        tag = decodeURIComponent(href.slice('#search?#'.length)).trim();
      } catch {
        return;
      }
      if (tag) options.onTag(tag);
    }
  }

  return { handleBodyClick, handleAttachmentClick };
}
