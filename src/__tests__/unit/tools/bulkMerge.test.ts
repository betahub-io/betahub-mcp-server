/**
 * Unit tests for the bulkMergeIssues and bulkMergeSuggestions tools
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { z } from 'zod';
import {
  bulkMergeIssues,
  bulkMergeIssuesDefinition,
  bulkMergeIssuesInputSchema,
  bulkMergeSuggestions,
  bulkMergeSuggestionsDefinition,
  bulkMergeSuggestionsInputSchema,
} from '../../../tools/bulkMerge.js';
import { ApiError } from '../../../errors.js';
import { API_BASE, clientAnswering, parseResult } from '../../helpers/wire.js';

const BUGS_MERGED = {
  issue: '74',
  merged: [{ merged_issue: '75', undo: { merged_issue_id: '75', previous_status: 'open' } }],
  regressions: [],
};

const SUGGESTIONS_MERGED = {
  suggestion: '12',
  merged: [{ merged_suggestion: 'g-34', undo: { merged_feature_request_id: 'g-34', previous_status: 'open' } }],
};

describe('bulkMergeIssues / bulkMergeSuggestions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('definitions', () => {
    it('are reversible writes that name the hourly limit, all-or-none and the undo', () => {
      for (const definition of [bulkMergeIssuesDefinition, bulkMergeSuggestionsDefinition]) {
        expect(definition.annotations).toEqual({
          readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true,
        });
        expect(definition.description).toContain('hourly limit');
        expect(definition.description).toContain('nothing changes');
        expect(definition.description).toContain('Confirm with the user');
      }
      expect(bulkMergeIssuesDefinition.description).toContain('undoMergeIssues');
      expect(bulkMergeSuggestionsDefinition.description).toContain('undoMergeSuggestions');
    });

    it('take 1 to 100 ids, as strings or numbers', () => {
      const bugs = z.object(bulkMergeIssuesInputSchema);
      const suggestions = z.object(bulkMergeSuggestionsInputSchema);

      expect(bugs.parse({ projectId: 'pr-1', targetIssueId: 74, duplicateIssueIds: [75, 'g-9'] }).duplicateIssueIds)
        .toEqual(['75', 'g-9']);
      expect(() => bugs.parse({ projectId: 'pr-1', targetIssueId: '74', duplicateIssueIds: [] })).toThrow();
      const tooMany = Array.from({ length: 101 }, (_, index) => index + 1);
      expect(() => suggestions.parse({ projectId: 'pr-1', targetSuggestionId: '12', duplicateSuggestionIds: tooMany }))
        .toThrow();
    });
  });

  it('merges many bugs into the target and says how to undo each', async () => {
    const { client, sent } = clientAnswering(200, BUGS_MERGED);

    const result = parseResult(await bulkMergeIssues({
      projectId: 'pr-1', targetIssueId: '74', duplicateIssueIds: ['75', 'g-9'],
    }, client));

    expect(sent()).toEqual({
      url: `${API_BASE}projects/pr-1/issues/74/merge_many.json`,
      method: 'POST',
      body: { merge_with_ids: ['75', 'g-9'] },
    });
    expect(result).toMatchObject({ project_id: 'pr-1', ...BUGS_MERGED });
    expect(result.note).toContain('undoMergeIssues');
  });

  it('merges bugs into a fixed bug as duplicates when asked, and says what became a regression otherwise', async () => {
    const { client, sent } = clientAnswering(200, { issue: '74', merged: [], regressions: ['75'] });

    const result = parseResult(await bulkMergeIssues({
      projectId: 'pr-1', targetIssueId: '74', duplicateIssueIds: ['75'], asRegression: false,
    }, client));

    expect(sent().body).toEqual({ merge_with_ids: ['75'], as_regression: false });
    expect(result.note).toContain('asRegression: false');
    expect(result.note).not.toContain('undoMergeIssues');
  });

  it("passes on BetaHub's reason when none was merged", async () => {
    const { client } = clientAnswering(422, { error: 'Already merged into another bug, or a draft: 75' });

    await expect(bulkMergeIssues({ projectId: 'pr-1', targetIssueId: '74', duplicateIssueIds: ['75'] }, client))
      .rejects.toThrow(/merge 1 bugs into 74: Already merged into another bug, or a draft: 75/);
  });

  it('names the ids BetaHub did not find', async () => {
    const { client } = clientAnswering(404, { error: 'Not found in this project: g-9' });

    const error = await bulkMergeIssues({ projectId: 'pr-1', targetIssueId: '74', duplicateIssueIds: ['g-9'] }, client)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as Error).message).toContain('g-9');
  });

  it('merges many suggestions into the target and says how to undo each', async () => {
    const { client, sent } = clientAnswering(200, SUGGESTIONS_MERGED);

    const result = parseResult(await bulkMergeSuggestions({
      projectId: 'pr-1', targetSuggestionId: '12', duplicateSuggestionIds: ['g-34'],
    }, client));

    expect(sent()).toEqual({
      url: `${API_BASE}projects/pr-1/feature_requests/12/merge_many.json`,
      method: 'POST',
      body: { merge_with_ids: ['g-34'] },
    });
    expect(result).toMatchObject({ project_id: 'pr-1', ...SUGGESTIONS_MERGED });
    expect(result.note).toContain('undoMergeSuggestions');
  });
});
