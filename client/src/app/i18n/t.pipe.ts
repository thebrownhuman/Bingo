import { Pipe, PipeTransform, inject } from '@angular/core';
import { I18nService } from './i18n.service';
import { MessageKey } from './messages';
import { MessageParams } from './types';

/**
 * `{{ 'login.title' | t }}` or `{{ 'room.players' | t: { n: count } }}`.
 * Impure on purpose: it reads the language signal, and a pure pipe would keep
 * its first answer after a language switch. The lookup is a cheap object read.
 */
@Pipe({ name: 't', pure: false })
export class TPipe implements PipeTransform {
  private readonly i18n = inject(I18nService);

  transform(key: MessageKey, params?: MessageParams): string {
    return this.i18n.t(key, params);
  }
}

/** `{{ 'room.players' | tn: count }}` picks `room.players.one` / `.other`. */
@Pipe({ name: 'tn', pure: false })
export class TnPipe implements PipeTransform {
  private readonly i18n = inject(I18nService);

  transform(key: Parameters<I18nService['tn']>[0], n: number, params?: MessageParams): string {
    return this.i18n.tn(key, n, params);
  }
}

/** `{{ error | tr }}`: English text from the server, in the current language when the catalogue knows it. */
@Pipe({ name: 'tr', pure: false })
export class TrPipe implements PipeTransform {
  private readonly i18n = inject(I18nService);

  transform(text: string | null | undefined): string {
    return this.i18n.tr(text);
  }
}
