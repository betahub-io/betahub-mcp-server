/**
 * Unit tests for the setSuggestionStatus tool
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { z } from 'zod';
import {
  bulkSetSuggestionStatus,
  bulkSetSuggestionStatusDefinition,
  bulkSetSuggestionStatusInputSchema,
  setSuggestionStatus,
  setSuggestionStatusDefinition,
  setSuggestionStatusInputSchema,
} from '../../../tools/suggestionStatus.js';
import { ApiError } from '../../../errors.js';
import { API_BASE, clientAnswering, missingScopeBody, parseResult } from '../../helpers/wire.js';
import { suggestionJson } from '../../helpers/factories.js';

describe('setSuggestionStatus', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('definition', () => {
    it('is a reversible, idempotent write that says who is told', () => {
      expect(setSuggestionStatusDefinition.annotations).toEqual({
        readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true,
      });
      expect(setSuggestionStatusDefinition.description).toContain('activity feed');
      expect(setSuggestionStatusDefinition.description).toContain('notification');
      expect(setSuggestionStatusDefinition.description).toContain('Confirm with the user before changing many suggestions');
    });

    it('takes only the public workflow statuses', () => {
      const schema = z.object(setSuggestionStatusInputSchema);

      expect(() => schema.parse({ projectId: 'pr-1', suggestionId: '12', status: 'rejected' })).toThrow();
      expect(() => schema.parse({ projectId: 'pr-1', suggestionId: '12', status: 'under_review' })).not.toThrow();
    });
  });

  it('sends a PATCH with only the status', async () => {
    const { client, sent } = clientAnswering(200, suggestionJson());

    const result = parseResult(
      await setSuggestionStatus({ projectId: 'pr-1', suggestionId: '12', status: 'planned' }, client)
    );

    expect(sent()).toEqual({
      url: `${API_BASE}projects/pr-1/feature_requests/12.json`,
      method: 'PATCH',
      body: { feature_request: { status: 'planned' } },
    });
    expect(result.suggestion).toMatchObject({ scoped_id: '12', status: 'planned', votes: 14 });
    expect(result.suggestion).not.toHaveProperty('attachments');
  });

  // The backend drops the status, without an error, when the user may edit suggestions but not moderate them.
  it('reports a status BetaHub did not change', async () => {
    const { client } = clientAnswering(200, suggestionJson({ status: 'open' }));

    await expect(setSuggestionStatus({ projectId: 'pr-1', suggestionId: '12', status: 'planned' }, client))
      .rejects.toThrow('BetaHub left suggestion 12 as "open"');
  });

  it('passes on how to get the missing access', async () => {
    const { client } = clientAnswering(403, missingScopeBody('suggestions.update'));

    const error = await setSuggestionStatus({ projectId: 'pr-1', suggestionId: '12', status: 'planned' }, client)
      .catch((e) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toContain('Failed to set the status of suggestion 12: access denied');
    expect(error.message).toContain('Missing access: suggestions.update.');
    expect(error.message).toContain('https://app.betahub.io/agent_auth');
  });

  it("passes on the backend's reason for refusing a status", async () => {
    const { client } = clientAnswering(422, {
      error: 'status must be one of: open, under_review, planned, started, completed, declined.',
    });

    await expect(setSuggestionStatus({ projectId: 'pr-1', suggestionId: '12', status: 'planned' }, client))
      .rejects.toThrow('Failed to set the status of suggestion 12: status must be one of');
  });
});

describe('bulkSetSuggestionStatus', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const UPDATED = { updated_count: 2, suggestions: [{ id: '12', status: 'planned' }, { id: 'g-34', status: 'planned' }] };

  it('is a reversible, idempotent write that names the hourly limit and all-or-none', () => {
    expect(bulkSetSuggestionStatusDefinition.annotations).toEqual({
      readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true,
    });
    expect(bulkSetSuggestionStatusDefinition.description).toContain('hourly limit');
    expect(bulkSetSuggestionStatusDefinition.description).toContain('nothing changes');
    expect(bulkSetSuggestionStatusDefinition.description).toContain('Confirm with the user before changing many suggestions');
  });

  it('takes 1 to 100 suggestions and a status of the public workflow', () => {
    const schema = z.object(bulkSetSuggestionStatusInputSchema);

    expect(schema.parse({ projectId: 'pr-1', suggestionIds: [12, 'g-34'], status: 'planned' }).suggestionIds)
      .toEqual(['12', 'g-34']);
    expect(() => schema.parse({ projectId: 'pr-1', suggestionIds: [], status: 'planned' })).toThrow();
    expect(() => schema.parse({ projectId: 'pr-1', suggestionIds: ['12'], status: 'rejected' })).toThrow();
  });

  it('sets the status of the listed suggestions as one PATCH', async () => {
    const { client, sent } = clientAnswering(200, UPDATED);

    const result = parseResult(await bulkSetSuggestionStatus({
      projectId: 'pr-1', suggestionIds: ['12', 'g-34'], status: 'planned',
    }, client));

    expect(sent()).toEqual({
      url: `${API_BASE}projects/pr-1/feature_requests/bulk_update.json`,
      method: 'PATCH',
      body: { feature_request_ids: ['12', 'g-34'], status: 'planned' },
    });
    expect(result).toEqual({ project_id: 'pr-1', ...UPDATED });
  });

  it("passes on BetaHub's reason when none changed", async () => {
    const { client } = clientAnswering(422, { error: 'Waiting in moderation, approve or reject them: 12' });

    await expect(bulkSetSuggestionStatus({ projectId: 'pr-1', suggestionIds: ['12'], status: 'planned' }, client))
      .rejects.toThrow('Failed to set the status of 1 suggestions: Waiting in moderation, approve or reject them: 12');
  });
});
