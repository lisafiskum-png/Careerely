import { afterEach, describe, expect, it, vi } from 'vitest'
import { logAIUsage } from '../../lib/ai'

afterEach(() => vi.restoreAllMocks())

describe('AI usage metering', () => {
  it.each(['resume_parse', 'job_evaluate', 'package_generate'] as const)('records only billable token counts and actual model for %s', operation => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const response = {
      model: 'claude-fixture',
      usage: { input_tokens: 30, output_tokens: 80, cache_creation_input_tokens: 1100, cache_read_input_tokens: 5000 },
      content: [{ text: 'private resume contents' }],
      id: 'private identifier',
    }
    logAIUsage(operation, response)
    expect(info).toHaveBeenCalledExactlyOnceWith('careerely.ai_usage', {
      operation, model: 'claude-fixture', input_tokens: 30, output_tokens: 80,
      cache_creation_input_tokens: 1100, cache_read_input_tokens: 5000,
    })
  })

  it('handles non-cached calls and skips absent or invalid usage', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    logAIUsage('resume_parse', { model: 'fixture', usage: { input_tokens: 1, output_tokens: 2 } })
    logAIUsage('resume_parse', { model: 'fixture' })
    logAIUsage('resume_parse', { model: 'fixture', usage: { input_tokens: -1, output_tokens: 2 } })
    expect(info).toHaveBeenCalledExactlyOnceWith('careerely.ai_usage', {
      operation: 'resume_parse', model: 'fixture', input_tokens: 1, output_tokens: 2,
      cache_creation_input_tokens: 0, cache_read_input_tokens: 0,
    })
  })
})
