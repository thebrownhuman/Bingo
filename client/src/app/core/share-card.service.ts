import { Injectable, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { ShareCardData, ShareOutcome, downloadBlob, renderShareCard, shareOrDownload } from './share-card';

/** Makes the result picture in this browser and shares or saves it. Nothing leaves the device but through the share sheet the player picks. */
@Injectable({ providedIn: 'root' })
export class ShareCardService {
  private readonly doc = inject(DOCUMENT);

  async share(data: ShareCardData): Promise<ShareOutcome> {
    const blob = await renderShareCard(data, () => this.doc.createElement('canvas'));
    return shareOrDownload(blob, data.title, {
      navigator: this.doc.defaultView?.navigator ?? {},
      download: (b, name) => downloadBlob(b, name, this.doc),
    });
  }
}
