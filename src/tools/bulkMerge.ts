/**
 * Bulk Merge Tools
 * Merge many duplicate bugs, or suggestions, into one in one call: all of them or none.
 */

import { getApiClient, type BetaHubApiClient } from '../api/client.js';
import type { BulkMergeIssuesResponse, BulkMergeSuggestionsResponse } from '../types/betahub.js';
import type { BulkMergeIssuesInput, BulkMergeSuggestionsInput, ToolResponse } from '../types/mcp.js';
import { jsonResponse } from './communityShared.js';
import { mergeIssuesInputSchema } from './mergeIssues.js';
import {
  FEED,
  WRITE_ANNOTATIONS,
  bugNotFound,
  issuePath,
  projectIdField,
  scopedIdField,
  scopedIdListField,
  suggestionIdField,
  suggestionIdListField,
  suggestionNotFound,
  suggestionPath,
  toWriteError,
} from './writeShared.js';

const ALL_OR_NONE =
  'All or none: when one cannot be merged (not found, already merged elsewhere, the target itself), nothing ' +
  'changes and the error names it.';
const COUNTED = "Each merged one counts against this agent's hourly limit of changes.";

export const bulkMergeIssuesInputSchema = {
  projectId: projectIdField,
  targetIssueId: scopedIdField('The bug to keep'),
  duplicateIssueIds: scopedIdListField('The bugs that duplicate it'),
  asRegression: mergeIssuesInputSchema.asRegression,
};

export const bulkMergeSuggestionsInputSchema = {
  projectId: projectIdField,
  targetSuggestionId: suggestionIdField('The suggestion to keep'),
  duplicateSuggestionIds: suggestionIdListField('The suggestions that duplicate it'),
};

export const bulkMergeIssuesDefinition = {
  title: 'Bulk Merge Bugs',
  description:
    'Merge many duplicate bugs into one target bug in one call, as mergeIssues does for one: each gets the status ' +
    'duplicate and points to the target. Into a closed target (or resolved, where the project counts that as ' +
    'fixed) they are linked as regressions instead and stay open, with nothing to undo, unless asRegression is ' +
    `false. ${ALL_OR_NONE} ${COUNTED} ${FEED} Keep the returned \`merged[].undo\` objects: undoMergeIssues takes ` +
    'one to reverse that merge. Confirm with the user first; findSimilarIssues finds candidates.',
  inputSchema: bulkMergeIssuesInputSchema,
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: false },
};

export const bulkMergeSuggestionsDefinition = {
  title: 'Bulk Merge Suggestions',
  description:
    'Merge many duplicate suggestions into one target suggestion in one call, as mergeSuggestions does for one: ' +
    'each gets the status duplicate, points to the target and its votes count toward it; one waiting in moderation ' +
    `cannot be merged. ${ALL_OR_NONE} ${COUNTED} ${FEED} Keep the returned \`merged[].undo\` objects: ` +
    'undoMergeSuggestions takes one to reverse that merge. Confirm with the user first.',
  inputSchema: bulkMergeSuggestionsInputSchema,
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: false },
};

export async function bulkMergeIssues(
  { projectId, targetIssueId, duplicateIssueIds, asRegression }: BulkMergeIssuesInput,
  apiClient?: BetaHubApiClient
): Promise<ToolResponse> {
  try {
    const client = apiClient || getApiClient();
    const result = await client.post<BulkMergeIssuesResponse>(issuePath(projectId, targetIssueId, 'merge_many'), {
      merge_with_ids: duplicateIssueIds,
      ...(asRegression === false && { as_regression: false }),
    });
    const notes: string[] = [];
    if (result.merged.length > 0) {
      notes.push('To reverse one merge, call undoMergeIssues with targetIssueId and that bug\'s `undo`.');
    }
    if (result.regressions.length > 0) {
      notes.push(`Bugs ${result.regressions.join(', ')} were not marked as duplicates: bug ${result.issue} is closed ` +
        '(or resolved, where the project counts that as fixed), so BetaHub linked them as regressions of it and ' +
        'left them open, with nothing to undo. To merge them as duplicates instead, call bulkMergeIssues again ' +
        'with them and asRegression: false.');
    }
    return jsonResponse({ project_id: projectId, ...result, note: notes.join(' ') });
  } catch (error) {
    throw toWriteError(
      error,
      `merge ${duplicateIssueIds.length} bugs into ${targetIssueId}`,
      bugNotFound(projectId, targetIssueId)
    );
  }
}

export async function bulkMergeSuggestions(
  { projectId, targetSuggestionId, duplicateSuggestionIds }: BulkMergeSuggestionsInput,
  apiClient?: BetaHubApiClient
): Promise<ToolResponse> {
  try {
    const client = apiClient || getApiClient();
    const result = await client.post<BulkMergeSuggestionsResponse>(
      suggestionPath(projectId, targetSuggestionId, 'merge_many'),
      { merge_with_ids: duplicateSuggestionIds }
    );
    return jsonResponse({
      project_id: projectId,
      ...result,
      note: 'To reverse one merge, call undoMergeSuggestions with targetSuggestionId and that suggestion\'s `undo`.',
    });
  } catch (error) {
    throw toWriteError(
      error,
      `merge ${duplicateSuggestionIds.length} suggestions into ${targetSuggestionId}`,
      suggestionNotFound(projectId, targetSuggestionId)
    );
  }
}
