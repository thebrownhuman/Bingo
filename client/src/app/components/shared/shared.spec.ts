import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PasswordRulesComponent } from './password-rules.component';
import { timeAgo } from './time';

describe('timeAgo', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  const ago = (seconds: number) => timeAgo(new Date(now - seconds * 1000).toISOString(), now);

  it('says how long ago in plain words', () => {
    expect(ago(20)).toBe('just now');
    expect(ago(5 * 60)).toBe('5 minutes ago');
    expect(ago(3 * 3600)).toBe('3 hours ago');
    expect(ago(24 * 3600)).toBe('yesterday');
    expect(ago(7 * 24 * 3600)).toBe('last week');
    expect(ago(90 * 24 * 3600)).toBe('3 months ago');
  });

  it('is empty for a date it cannot read', () => {
    expect(timeAgo('not a date', now)).toBe('');
  });
});

describe('PasswordRulesComponent', () => {
  @Component({ imports: [PasswordRulesComponent], template: `<app-password-rules [password]="pw()" />` })
  class Host {
    readonly pw = signal('');
  }

  it('ticks off each rule as the password meets it', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const items = () => Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('li'));
    const state = () => items().map((li) => li.classList.contains('ok'));
    expect(items().map((li) => li.textContent?.trim())).toEqual([
      'At least 10 characters: not yet',
      'No more than 72 bytes: not yet',
    ]);

    fixture.componentInstance.pw.set('short');
    fixture.detectChanges();
    expect(state()).toEqual([false, true]);

    fixture.componentInstance.pw.set('long enough now');
    fixture.detectChanges();
    expect(state()).toEqual([true, true]);
    expect(items()[0].querySelector('.vh')!.textContent).toBe(': done');

    fixture.componentInstance.pw.set('é'.repeat(40));
    fixture.detectChanges();
    expect(state()).toEqual([true, false]);
  });
});
