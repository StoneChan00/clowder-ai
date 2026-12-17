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
});
