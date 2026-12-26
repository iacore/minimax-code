/**
 * Effect Schema cron config parsing: defaults, the legacy `main` session alias,
 * nullable keepSessions, and active-hours format checks.
 */

import { Result, Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import {
  ActiveHoursSchema,
  CronConfigSchema,
  CronFrontmatterSchema,
  DeliveryConfigSchema,
  SessionConfigSchema,
  StoredSessionConfigSchema,
} from '@mavis/cron';

describe('cron config schemas', () => {
  it('fills defaults on CronConfigSchema', () => {
    const config = Schema.decodeUnknownSync(CronConfigSchema)({
      schedule: '0 9 * * *',
      prompt: 'run',
    });
    expect(config).toMatchObject({
      disabled: false,
      schedule: '0 9 * * *',
      scheduleType: 'cron',
      prompt: 'run',
      session: { mode: 'new' },
    });
    expect(config).not.toHaveProperty('delivery');
  });

  it('normalizes the legacy main session alias only on storage reads', () => {
    expect(Schema.decodeUnknownSync(StoredSessionConfigSchema)({ mode: 'main' })).toEqual({
      mode: 'root',
    });
    expect(Schema.decodeUnknownSync(StoredSessionConfigSchema)({ mode: 'root' })).toEqual({
      mode: 'root',
    });
    expect(Result.isFailure(Schema.decodeUnknownResult(SessionConfigSchema)({ mode: 'main' }))).toBe(
      true,
    );
    const frontmatter = Schema.decodeUnknownSync(CronFrontmatterSchema)({
      schedule: '0 9 * * *',
      session: { mode: 'main' },
    });
    expect(frontmatter).toMatchObject({
      disabled: false,
      scheduleType: 'cron',
      session: { mode: 'root' },
    });
  });

  it('accepts nullable keepSessions and rejects invalid counts', () => {
    expect(Schema.decodeUnknownSync(SessionConfigSchema)({ mode: 'new', keepSessions: null })).toEqual(
      { mode: 'new', keepSessions: null },
    );
    expect(Schema.decodeUnknownSync(SessionConfigSchema)({ mode: 'new', keepSessions: 2 })).toEqual({
      mode: 'new',
      keepSessions: 2,
    });
    expect(
      Result.isFailure(
        Schema.decodeUnknownResult(SessionConfigSchema)({ mode: 'new', keepSessions: 0 }),
      ),
    ).toBe(true);
  });

  it('keeps delivery optional but validated when present', () => {
    expect(Schema.decodeUnknownSync(DeliveryConfigSchema)(undefined)).toBeUndefined();
    expect(
      Schema.decodeUnknownSync(DeliveryConfigSchema)({ channel: 'c', chatId: 'x' }),
    ).toEqual({ channel: 'c', chatId: 'x' });
    expect(
      Result.isFailure(Schema.decodeUnknownResult(DeliveryConfigSchema)({ channel: 'c' })),
    ).toBe(true);
  });

  it('requires HH:MM active hours', () => {
    expect(Schema.decodeUnknownSync(ActiveHoursSchema)({ start: '09:00', end: '17:30' })).toEqual({
      start: '09:00',
      end: '17:30',
    });
    const invalid = Schema.decodeUnknownResult(ActiveHoursSchema)({ start: '9:00', end: '17:30' });
    expect(Result.isFailure(invalid)).toBe(true);
    if (Result.isFailure(invalid)) expect(invalid.failure.message).toContain('Must be HH:MM format');
  });
});
