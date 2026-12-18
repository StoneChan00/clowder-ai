// biome-ignore lint/correctness/noUnusedImports: React must be in scope for renderToStaticMarkup JSX
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ChatMessageMetadata } from '@/stores/chatStore';
import { MessageUsageDetails, MetadataBadge } from '../MetadataBadge';
import { summarizeMessageUsage } from '../message-usage';

const usage = {
  inputTokens: 456_669, // total input = fresh + cache read + cache write
  outputTokens: 1_762,
  cacheReadTokens: 455_808,
  cacheCreationTokens: 0,
  durationApiMs: 8_810,
};
const metadata: ChatMessageMetadata = { model: 'deepseek-flash', provider: 'deepseek-official', usage };

describe('MetadataBadge usage throughput', () => {
  it('shows tok/s inline in the collapsed footer when a duration is present', () => {
    const html = renderToStaticMarkup(<MetadataBadge metadata={metadata} />);
    expect(html).toContain('200.0 tok/s');
    expect(html).toContain('data-tokens-per-second="200"');
  });

  it('does not show tok/s when the provider reported no duration', () => {
    const html = renderToStaticMarkup(
      <MetadataBadge
        metadata={{
          model: 'deepseek-flash',
          provider: 'deepseek-official',
          usage: { inputTokens: 100, outputTokens: 20 },
        }}
      />,
    );
    expect(html).not.toContain('tok/s');
    expect(html).not.toContain('data-tokens-per-second');
    expect(html).not.toContain('data-turn-average-tokens-per-second');
  });

  it('labels wall-clock speed as a turn average that includes tool time', () => {
    const usageWallClock = { inputTokens: 1_000, outputTokens: 100, turnWallClockMs: 2_000 };
    const html = renderToStaticMarkup(
      <MetadataBadge metadata={{ model: 'deepseek-flash', provider: 'opencode', usage: usageWallClock }} />,
    );
    expect(html).toContain('轮均 50.0 tok/s');
    expect(html).toContain('data-turn-average-tokens-per-second="50"');
    expect(html).toContain('title="轮次平均速度（含工具时间）"');
    expect(html).not.toContain('data-tokens-per-second');

    const detailsHtml = renderToStaticMarkup(
      <MessageUsageDetails
        metadata={{ model: 'deepseek-flash', provider: 'opencode', usage: usageWallClock }}
        summary={summarizeMessageUsage(usageWallClock)!}
      />,
    );
    expect(detailsHtml).toContain('轮次平均速度（含工具时间）');
    expect(detailsHtml).toContain('50.0 tok/s');
    expect(detailsHtml).not.toContain('吞吐速率');
  });

  it('labels cross-turn cumulative usage and omits per-turn rates', () => {
    const cumulativeUsage = {
      inputTokens: 10_000,
      outputTokens: 500,
      durationMs: 5_000,
      turnWallClockMs: 8_000,
      isCumulativeUsage: true,
    };
    const html = renderToStaticMarkup(
      <MetadataBadge metadata={{ model: 'gemini', provider: 'google', usage: cumulativeUsage }} />,
    );
    expect(html).not.toContain('tok/s');
    const detailsHtml = renderToStaticMarkup(
      <MessageUsageDetails
        metadata={{ model: 'gemini', provider: 'google', usage: cumulativeUsage }}
        summary={summarizeMessageUsage(cumulativeUsage)!}
      />,
    );
    expect(detailsHtml).toContain('跨轮累计');
    expect(detailsHtml).not.toContain('本轮用量');
    expect(detailsHtml).not.toContain('tok/s');
  });

  it('omits cache rows when the provider reported no cache fields', () => {
    const noCache = { inputTokens: 1_000, outputTokens: 50 };
    const detailsHtml = renderToStaticMarkup(
      <MessageUsageDetails
        metadata={{ model: 'deepseek-flash', provider: 'opencode', usage: noCache }}
        summary={summarizeMessageUsage(noCache)!}
      />,
    );
    expect(detailsHtml).toContain('未缓存输入');
    expect(detailsHtml).toContain('1,000 tok');
    expect(detailsHtml).not.toContain('缓存读取');
    expect(detailsHtml).not.toContain('缓存写入');
    expect(detailsHtml).not.toContain('缓存命中');
  });

  it('shows an expand affordance only when usage is present', () => {
    expect(renderToStaticMarkup(<MetadataBadge metadata={metadata} />)).toContain('data-icon="usage-detail-chevron"');
    expect(
      renderToStaticMarkup(<MetadataBadge metadata={{ model: 'deepseek-flash', provider: 'deepseek-official' }} />),
    ).not.toContain('data-icon="usage-detail-chevron"');
  });

  it('renders the dsh-web-style breakdown rows', () => {
    const summary = summarizeMessageUsage(usage);
    expect(summary).not.toBeNull();
    const html = renderToStaticMarkup(<MessageUsageDetails metadata={metadata} summary={summary!} />);
    for (const text of [
      '本轮用量',
      '458,431 tok',
      '提供方 / 模型',
      'deepseek-official / deepseek-flash',
      '缓存命中',
      '99.8%',
      '未缓存输入',
      '861 tok',
      '缓存读取',
      '455,808 tok',
      '缓存写入',
      '0 tok',
      '输出',
      '1,762 tok',
      '吞吐速率',
      '200.0 tok/s',
    ]) {
      expect(html).toContain(text);
    }
  });

  it('expands the breakdown below the button on click (outside the button)', async () => {
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<MetadataBadge metadata={metadata} />);
    });
    expect(container.querySelector('[data-testid="message-usage-details"]')).toBeNull();
    act(() => {
      (container.querySelector('[data-testid="message-metadata"]') as HTMLButtonElement).click();
    });
    const details = container.querySelector('[data-testid="message-usage-details"]');
    expect(details?.textContent).toContain('本轮用量');
    expect(details?.closest('button')).toBeNull();
    act(() => root.unmount());
    container.remove();
  });

  it('shows the runtime/config resolvedModel when the requested model is empty', () => {
    const html = renderToStaticMarkup(
      <MetadataBadge metadata={{ model: '', resolvedModel: 'deepseek-flash', provider: 'openai' }} />,
    );
    expect(html).toContain('deepseek-flash · openai');
    expect(html).not.toContain('unknown');
    expect(html).toContain('data-resolved-model="deepseek-flash"');

    const detailsHtml = renderToStaticMarkup(
      <MessageUsageDetails
        metadata={{
          model: '',
          resolvedModel: 'deepseek-flash',
          provider: 'openai',
          usage: { outputTokens: 10 },
        }}
        summary={summarizeMessageUsage({ outputTokens: 10 })!}
      />,
    );
    expect(detailsHtml).toContain('openai / deepseek-flash');
    expect(detailsHtml).not.toContain('unknown');
  });

  it('keeps the requested model primary when it is present', () => {
    const html = renderToStaticMarkup(
      <MetadataBadge metadata={{ model: 'gpt-5.6-sol', resolvedModel: 'deepseek-flash', provider: 'openai' }} />,
    );
    expect(html).toContain('gpt-5.6-sol · openai');
    expect(html).not.toContain('deepseek-flash');
  });

  it('never compares display-only resolvedModel against servedModel (same or different)', () => {
    for (const servedModel of ['deepseek-flash', 'other-model']) {
      const html = renderToStaticMarkup(
        <MetadataBadge metadata={{ model: '', resolvedModel: 'deepseek-flash', servedModel, provider: 'openai' }} />,
      );
      expect(html).not.toContain('data-served-consistent');
      expect(html).not.toContain('data-served-reroute');
      expect(html).not.toContain('上游换模');
      expect(html).not.toContain('✓');
      expect(html).not.toContain('→');
      expect(html).toContain('deepseek-flash · openai');
      expect(html).toContain('data-resolved-model="deepseek-flash"');
      expect(html).toContain('请求模型未知');
    }
  });
});
