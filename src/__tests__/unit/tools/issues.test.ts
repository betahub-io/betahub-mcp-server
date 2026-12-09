/**
 * Unit tests for issues tool
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { listIssues, listIssuesDefinition, listIssuesInputSchema } from '../../../tools/issues.js';
import * as apiClient from '../../../api/client.js';
import { NotFoundError, AccessDeniedError, ApiError } from '../../../errors.js';
import { createIssuesResponse } from '../../helpers/factories.js';
import { z } from 'zod';

describe('Issues Tool', () => {
  let mockClient: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockClient = {
      get: vi.fn()
    };
    vi.spyOn(apiClient, 'getApiClient').mockReturnValue(mockClient);
  });

  describe('listIssuesDefinition', () => {
    it('should have correct metadata', () => {
      expect(listIssuesDefinition.title).toBe('List Issues/Bugs');
      expect(listIssuesDefinition.description).toBe('List issues (bug reports) from a BetaHub project');
      expect(listIssuesDefinition.inputSchema).toBeDefined();
    });
  });

  describe('listIssuesInputSchema', () => {
    it('should validate required projectId', () => {
      const schema = z.object(listIssuesInputSchema);

      expect(() => schema.parse({})).toThrow();
      expect(() => schema.parse({ projectId: 'pr-123' })).not.toThrow();
    });

    it('should validate status enum values', () => {
      const schema = z.object(listIssuesInputSchema);

      expect(() => schema.parse({ projectId: 'pr-123', status: 'open' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', status: 'in_progress' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', status: 'needs_more_info' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', status: 'resolved' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', status: 'closed' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', status: 'wont_fix' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', status: 'duplicate' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', status: 'pending_moderation' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', status: 'invalid' })).toThrow();
    });

    it('should validate priority enum values', () => {
      const schema = z.object(listIssuesInputSchema);

      expect(() => schema.parse({ projectId: 'pr-123', priority: 'low' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', priority: 'medium' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', priority: 'high' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', priority: 'critical' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', priority: 'blocker' })).not.toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', priority: 'invalid' })).toThrow();
    });

    it('should validate page and perPage ranges', () => {
      const schema = z.object(listIssuesInputSchema);

      expect(() => schema.parse({ projectId: 'pr-123', page: 0 })).toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', page: 1 })).not.toThrow();

      expect(() => schema.parse({ projectId: 'pr-123', perPage: 0 })).toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', perPage: 101 })).toThrow();
      expect(() => schema.parse({ projectId: 'pr-123', perPage: 100 })).not.toThrow();
    });
  });

  describe('listIssues', () => {
    it('should fetch issues with default parameters', async () => {
      const response = createIssuesResponse(5);
      mockClient.get.mockResolvedValue(response);

      const result = await listIssues({ projectId: 'pr-test-123' });

      expect(mockClient.get).toHaveBeenCalledWith('projects/pr-test-123/issues.json');

      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.issues).toHaveLength(5);
      expect(parsed.project_id).toBe('pr-test-123');
      expect(parsed.filters.status).toBeUndefined();
      expect(parsed.filters.priority).toBeUndefined();
    });

    it('should fetch issues with status filter', async () => {
      const response = createIssuesResponse(3);
      mockClient.get.mockResolvedValue(response);

      await listIssues({
        projectId: 'pr-test',
        status: 'in_progress'
      });

      expect(mockClient.get).toHaveBeenCalledWith('projects/pr-test/issues.json?status=in_progress');
    });

    it('lists the possible duplicates waiting for the team (pending_moderation)', async () => {
      mockClient.get.mockResolvedValue(createIssuesResponse(1));

      await listIssues({ projectId: 'pr-test', status: 'pending_moderation' });

      expect(mockClient.get).toHaveBeenCalledWith('projects/pr-test/issues.json?status=pending_moderation');
    });

    it('explains the pending_moderation filter and where to settle it', () => {
      const description = listIssuesInputSchema.status.description ?? '';

      expect(description).toContain('pending_moderation');
      expect(description).toContain('resolveDuplicateSuggestion');
      expect(description).toContain('developers only');
    });

    it('should fetch issues with priority filter', async () => {
      const response = createIssuesResponse(3);
      mockClient.get.mockResolvedValue(response);

      await listIssues({
        projectId: 'pr-test',
        priority: 'high'
      });

      expect(mockClient.get).toHaveBeenCalledWith('projects/pr-test/issues.json?priority=high');
    });

    it('should fetch issues with pagination', async () => {
      const response = createIssuesResponse(10, 2);
      mockClient.get.mockResolvedValue(response);

      const result = await listIssues({
        projectId: 'pr-test',
        page: 2,
        perPage: 50
      });

      expect(mockClient.get).toHaveBeenCalledWith('projects/pr-test/issues.json?page=2&per_page=50');

      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.pagination.current_page).toBe(2);
      expect(parsed.pagination.per_page).toBe(20); // From response
    });

    it('should combine multiple query parameters', async () => {
      const response = createIssuesResponse(5);
      mockClient.get.mockResolvedValue(response);

      await listIssues({
        projectId: 'pr-test',
        status: 'open',
        priority: 'critical',
        page: 3,
        perPage: 30
      });

      expect(mockClient.get).toHaveBeenCalledWith('projects/pr-test/issues.json?page=3&per_page=30&status=open&priority=critical');
    });

    it('asks for the hottest issues first with sort=heat', async () => {
      mockClient.get.mockResolvedValue(createIssuesResponse(2));

      const result = await listIssues({ projectId: 'pr-test', sort: 'heat' });

      expect(mockClient.get).toHaveBeenCalledWith('projects/pr-test/issues.json?sort=heat');
      expect(JSON.parse(result.content[0].text).filters.sort).toBe('heat');
    });

    it('leaves sort out for the default id order', async () => {
      mockClient.get.mockResolvedValue(createIssuesResponse(1));

      await listIssues({ projectId: 'pr-test', sort: 'id' });

      expect(mockClient.get).toHaveBeenCalledWith('projects/pr-test/issues.json');
    });

    it('returns heat and peak_heat of each issue', async () => {
      const response = createIssuesResponse(1);
      response.issues[0] = { ...response.issues[0], heat: 37, peak_heat: 52 };
      mockClient.get.mockResolvedValue(response);

      const result = await listIssues({ projectId: 'pr-test' });

      const [issue] = JSON.parse(result.content[0].text).issues;
      expect(issue.heat).toBe(37);
      expect(issue.peak_heat).toBe(52);
    });

    // Agent feedback 20: the list leaves archived bugs out, and did not say which bugs were archived.
    it('lists only archived bugs with archived: true', async () => {
      mockClient.get.mockResolvedValue(createIssuesResponse(1));

      const result = await listIssues({ projectId: 'pr-test', archived: true });

      expect(mockClient.get).toHaveBeenCalledWith('projects/pr-test/issues.json?archived=true');
      expect(JSON.parse(result.content[0].text).filters.archived).toBe(true);
    });

    it('returns whether each issue is archived', async () => {
      const response = createIssuesResponse(1);
      response.issues[0] = { ...response.issues[0], archived: true };
      mockClient.get.mockResolvedValue(response);

      const result = await listIssues({ projectId: 'pr-test', archived: true });

      expect(JSON.parse(result.content[0].text).issues[0].archived).toBe(true);
    });

    it('should handle 404 errors as NotFoundError', async () => {
      mockClient.get.mockRejectedValue(new ApiError('API request failed: Not Found', 404, 'endpoint'));

      await expect(listIssues({ projectId: 'invalid' }))
        .rejects.toThrow(NotFoundError);
    });

    it('should handle 403 errors as AccessDeniedError', async () => {
      mockClient.get.mockRejectedValue(new ApiError('API request failed: Forbidden', 403, 'endpoint'));

      await expect(listIssues({ projectId: 'private' }))
        .rejects.toThrow(AccessDeniedError);
    });

    it('should handle generic errors', async () => {
      mockClient.get.mockRejectedValue(new Error('Network failure'));

      await expect(listIssues({ projectId: 'pr-test' }))
        .rejects.toThrow('Failed to fetch issues: Network failure');
    });

    it('should format issue data correctly', async () => {
      const response = createIssuesResponse(1);
      response.issues[0] = {
        ...response.issues[0],
        status: 'in_progress',
        priority: 'high',
        score: 10,
        steps_to_reproduce: [{ step: 'Step 1' }, { step: 'Step 2' }]
      };

      mockClient.get.mockResolvedValue(response);

      const result = await listIssues({ projectId: 'pr-test' });
      const parsed = JSON.parse(result.content[0].text);

      expect(parsed.issues[0].status).toBe('in_progress');
      expect(parsed.issues[0].priority).toBe('high');
      expect(parsed.issues[0].score).toBe(10);
      expect(parsed.issues[0].steps_to_reproduce).toHaveLength(2);
    });

    it('should handle empty issues', async () => {
      mockClient.get.mockResolvedValue({
        issues: [],
        pagination: {
          current_page: 1,
          total_pages: 0,
          total_count: 0,
          per_page: 20
        }
      });

      const result = await listIssues({ projectId: 'pr-empty' });
      const parsed = JSON.parse(result.content[0].text);

      expect(parsed.issues).toHaveLength(0);
      expect(parsed.pagination.total_count).toBe(0);
    });

    it('should truncate description to 300 chars by default', async () => {
      const longDescription = 'X'.repeat(500);
      const response = createIssuesResponse(1);
      response.issues[0] = { ...response.issues[0], description: longDescription };
      mockClient.get.mockResolvedValue(response);

      const result = await listIssues({ projectId: 'pr-test' });
      const parsed = JSON.parse(result.content[0].text);

      expect(parsed.issues[0].description).toBe('X'.repeat(300) + '...');
    });

    it('should accept fields parameter and return only specified fields', async () => {
      const response = createIssuesResponse(1);
      mockClient.get.mockResolvedValue(response);

      const result = await listIssues({
        projectId: 'pr-test',
        fields: ['id', 'title', 'status', 'url'],
      } as any);
      const parsed = JSON.parse(result.content[0].text);

      expect(Object.keys(parsed.issues[0])).toEqual(['id', 'title', 'status', 'url']);
    });

    it('should accept maxFieldLength=0 and return full content', async () => {
      const longDescription = 'Y'.repeat(500);
      const response = createIssuesResponse(1);
      response.issues[0] = { ...response.issues[0], description: longDescription };
      mockClient.get.mockResolvedValue(response);

      const result = await listIssues({
        projectId: 'pr-test',
        maxFieldLength: 0,
      } as any);
      const parsed = JSON.parse(result.content[0].text);

      expect(parsed.issues[0].description).toBe(longDescription);
    });

    it('should accept custom maxFieldLength', async () => {
      const longDescription = 'Z'.repeat(200);
      const response = createIssuesResponse(1);
      response.issues[0] = { ...response.issues[0], description: longDescription };
      mockClient.get.mockResolvedValue(response);

      const result = await listIssues({
        projectId: 'pr-test',
        maxFieldLength: 100,
      } as any);
      const parsed = JSON.parse(result.content[0].text);

      expect(parsed.issues[0].description).toBe('Z'.repeat(100) + '...');
    });
  });

  describe('listIssuesInputSchema', () => {
    it('should validate fields as array of valid field names', () => {
      const schema = z.object(listIssuesInputSchema);

      const result = schema.parse({
        projectId: 'pr-123',
        fields: ['id', 'title', 'status'],
      });
      expect(result.fields).toEqual(['id', 'title', 'status']);
    });

    it('should reject invalid field names', () => {
      const schema = z.object(listIssuesInputSchema);

      expect(() => schema.parse({
        projectId: 'pr-123',
        fields: ['id', 'invalid_field'],
      })).toThrow();
    });

    it('offers sort by id or heat only', () => {
      const schema = z.object(listIssuesInputSchema);

      expect(schema.safeParse({ projectId: 'pr-test', sort: 'heat' }).success).toBe(true);
      expect(schema.safeParse({ projectId: 'pr-test', sort: 'id' }).success).toBe(true);
      expect(schema.safeParse({ projectId: 'pr-test', sort: 'created_at' }).success).toBe(false);
    });

    it('should validate maxFieldLength as non-negative integer', () => {
      const schema = z.object(listIssuesInputSchema);

      expect(() => schema.parse({
        projectId: 'pr-123',
        maxFieldLength: 100,
      })).not.toThrow();

      expect(() => schema.parse({
        projectId: 'pr-123',
        maxFieldLength: 0,
      })).not.toThrow();

      expect(() => schema.parse({
        projectId: 'pr-123',
        maxFieldLength: -1,
      })).toThrow();
    });
  });
});