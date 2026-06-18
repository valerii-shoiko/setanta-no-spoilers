import { SPOILER_REGEXES, SPOILER_KEYWORDS } from './patterns';
import { UserSettings } from '../storage/store';

export class DomFilter {
  private observer: MutationObserver | null = null;
  private settings: UserSettings;

  constructor(settings: UserSettings) {
    this.settings = settings;
  }

  public start(): void {
    if (!this.settings.spoilerProtectionEnabled) return;

    // RULE: If we are on a MEGOGO preview/details sheet page, do not engage blurring
    if (this.isMegogoPreviewPage()) {
      this.clearModifications();
      return;
    }

    const targetRoot = document.body || document.documentElement;
    this.processMutatedNode(targetRoot as HTMLElement);

    this.observer = new MutationObserver((mutations) => {
      // Re-evaluate on dynamic SPA route changes
      if (this.isMegogoPreviewPage()) {
        this.clearModifications();
        return;
      }

      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            this.processMutatedNode(node as HTMLElement);
          }
        }
      }
    });

    this.observer.observe(targetRoot, {
      childList: true,
      subtree: true
    });
  }

  public stop(): void {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    this.clearModifications();
  }

  // Identifies MEGOGO preview, movie, show description or generic metadata landing layouts
  private isMegogoPreviewPage(): boolean {
    const host = window.location.hostname;
    if (!host.includes('megogo.net')) return false;

    const path = window.location.pathname;
    
    // 1. URL Path Check: MEGOGO handles preview description pages via /view/, /movie/, /show/, /details/
    const isPreviewRoute = /\/(view|movie|show|details|series)\//i.test(path);

    // 2. Structural Layout Fallback Check: Check if a landing summary sheet component exists
    const hasDetailsLayout = document.querySelector('.video-details') || 
                             document.querySelector('.b-item-description') || 
                             document.querySelector('.item-info');

    return isPreviewRoute || !!hasDetailsLayout;
  }

  private processMutatedNode(root: HTMLElement): void {
    // Prevent filtering if structural elements belong to a preview view layer
    if (!root || this.isMegogoPreviewPage()) return;
    
    // 1. Process Graphic Thumbnails/Image Previews safely
    const assets = root.querySelectorAll('img, picture, [style*="background-image"]');
    assets.forEach((element) => {
      const htmlElement = element as HTMLElement;
      if (this.isElementInsideSpoilerZone(htmlElement)) {
        this.applyVisualMask(htmlElement, 'visual');
      }
    });

    // 2. Process Text Nodes (Scores, Stats, Clocks) surgically inside inner elements
    const textualElements = root.querySelectorAll('span, p, div, h1, h2, h3, h4, strong, em');
    textualElements.forEach((element) => {
      const htmlElement = element as HTMLElement;
      
      if (htmlElement.hasAttribute('data-spoiler-scrubbed') || htmlElement.children.length > 2) {
        return;
      }

      const contentText = htmlElement.innerText?.trim();
      if (!contentText) return;

      const patternMatch = SPOILER_REGEXES.some(regex => regex.test(contentText));
      const keywordMatch = SPOILER_KEYWORDS.some(word => contentText.toUpperCase().includes(word));

      if (patternMatch || keywordMatch) {
        this.applyVisualMask(htmlElement, 'text');
      }
    });
  }

  private isElementInsideSpoilerZone(element: HTMLElement): boolean {
    let current: HTMLElement | null = element;
    for (let i = 0; i < 4; i++) {
      if (!current) break;
      const contextString = current.innerText?.toUpperCase() || '';
      const containsFlags = SPOILER_KEYWORDS.some(kw => contextString.includes(kw)) ||
                           SPOILER_REGEXES.some(reg => reg.test(contextString));
      if (containsFlags) return true;
      current = current.parentElement;
    }
    return false;
  }

  private applyVisualMask(element: HTMLElement, targetType: 'visual' | 'text'): void {
    element.setAttribute('data-spoiler-scrubbed', 'true');
    
    if (targetType === 'visual') {
      element.style.filter = 'blur(25px) grayscale(100%)';
      element.style.transition = 'filter 0.4s ease-in-out';
    } else {
      element.style.filter = 'blur(8px)';
      element.style.userSelect = 'none';
      element.style.pointerEvents = 'auto'; 
      element.style.backgroundColor = 'rgba(0, 0, 0, 0.15)';
      element.style.borderRadius = '3px';
    }
  }

  private clearModifications(): void {
    const records = document.querySelectorAll('[data-spoiler-scrubbed]');
    records.forEach((element) => {
      const htmlElement = element as HTMLElement;
      htmlElement.removeAttribute('data-spoiler-scrubbed');
      htmlElement.style.filter = '';
      htmlElement.style.userSelect = '';
      htmlElement.style.backgroundColor = '';
      htmlElement.style.borderRadius = '';
    });
  }
}