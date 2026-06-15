export interface PlayerRef {
  videoElement: HTMLVideoElement;
  type: 'html5' | 'videojs' | 'shaka' | 'unknown';
}

export class PlayerDetector {
  private discoveryInterval: number | null = null;
  private activeVideoRef: HTMLVideoElement | null = null;

  public findActivePlayer(callback: (player: PlayerRef) => void): void {
    if (this.discoveryInterval) window.clearInterval(this.discoveryInterval);

    this.discoveryInterval = window.setInterval(() => {
      const allVideos: HTMLVideoElement[] = [];
      this.locateAllVideosDeep(document, allVideos);

      if (allVideos.length === 0) return;

      let bestVideo: HTMLVideoElement | null = null;
      let highestScore = -1;

      // Grade discovered video channels to isolate the real streaming container
      for (const video of allVideos) {
        let score = 0;
        const rect = video.getBoundingClientRect();

        // Vector 1: Media Source Extensions (HLS/DASH targets use local blob allocations)
        if (video.src && video.src.startsWith('blob:')) score += 100;
        
        // Vector 2: Viewport screen allocation bounds
        if (rect.width > 400 && rect.height > 200) score += 60;
        
        // Vector 3: Ongoing active playback state metrics
        if (video.readyState >= 2) score += 30;
        if (!video.paused || video.currentTime > 0) score += 20;

        // Eliminate tiny 0x0 trackers or closed ad frame structures
        if (rect.width === 0 || rect.height === 0) score -= 150;

        if (score > highestScore) {
          highestScore = score;
          bestVideo = video;
        }
      }

      // If the highest scoring video changes, switch tracking focus to it
      if (bestVideo && bestVideo !== this.activeVideoRef && highestScore > 40) {
        this.activeVideoRef = bestVideo;
        
        let identifiedType: 'html5' | 'videojs' | 'shaka' | 'unknown' = 'html5';
        if (bestVideo.classList.contains('vjs-tech')) identifiedType = 'videojs';
        if (document.querySelector('[data-shaka-player-container]') || bestVideo.closest('[data-shaka-player-container]')) {
          identifiedType = 'shaka';
        }

        callback({
          videoElement: bestVideo,
          type: identifiedType
        });
      }
    }, 400);
  }

  private locateAllVideosDeep(root: Document | ShadowRoot | HTMLElement, list: HTMLVideoElement[]): void {
    if (!root) return;

    const videos = root.querySelectorAll('video');
    videos.forEach(v => {
      if (v instanceof HTMLVideoElement) list.push(v);
    });

    const children = root.querySelectorAll('*');
    for (const child of children) {
      const element = child as HTMLElement;
      
      if (element.shadowRoot) {
        this.locateAllVideosDeep(element.shadowRoot, list);
      }

      if (element.tagName === 'IFRAME') {
        try {
          const iframe = element as HTMLIFrameElement;
          if (iframe.contentDocument) {
            this.locateAllVideosDeep(iframe.contentDocument, list);
          }
        } catch (e) {
          // Ignores cross-origin restrictions cleanly
        }
      }
    }
  }

  public cancelDiscovery(): void {
    if (this.discoveryInterval) {
      window.clearInterval(this.discoveryInterval);
      this.discoveryInterval = null;
    }
    this.activeVideoRef = null;
  }
}