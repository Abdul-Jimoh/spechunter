import { describe, expect, it } from 'vitest';
import { UNTRUSTED_LABEL, setText, telemetryText, untrustedLabel } from '../src/render/text.js';

describe('setText', () => {
  it('writes a plain value as one text node', () => {
    const el = document.createElement('p');
    setText(el, 'payment.charge');
    expect(el.childNodes).toHaveLength(1);
    expect(el.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(el.textContent).toBe('payment.charge');
  });

  it('keeps markup in a value as text and creates no element from it', () => {
    const el = document.createElement('p');
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    setText(el, hostile);
    expect(el.children).toHaveLength(0);
    expect(el.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(el.textContent).toBe(hostile);
  });

  it('writes a cut value followed by the cut mark with the original length', () => {
    const el = document.createElement('p');
    setText(el, { truncated: true, value: 'a'.repeat(256), originalLength: 900 });
    expect(el.childNodes).toHaveLength(2);
    expect(el.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(el.firstChild?.textContent).toBe('a'.repeat(256));
    const mark = el.lastElementChild;
    expect(mark?.className).toBe('cut-mark');
    expect(mark?.textContent).toBe(' [cut; 900 characters in full]');
  });

  it('replaces what the element held before', () => {
    const el = document.createElement('p');
    setText(el, { truncated: true, value: 'old', originalLength: 300 });
    setText(el, 'new');
    expect(el.childNodes).toHaveLength(1);
    expect(el.textContent).toBe('new');
  });

  it('writes numbers and booleans as text', () => {
    const el = document.createElement('span');
    setText(el, 503);
    expect(el.textContent).toBe('503');
    setText(el, false);
    expect(el.textContent).toBe('false');
  });

  it('builds a telemetry element in the mono class', () => {
    const el = telemetryText(document, 'code', 'trace-1');
    expect(el.tagName).toBe('CODE');
    expect(el.classList.contains('telemetry')).toBe(true);
    expect(el.textContent).toBe('trace-1');
  });
});

describe('untrustedLabel', () => {
  it('holds the fixed Untrusted_Label text', () => {
    expect(untrustedLabel(document).textContent).toBe(
      'Telemetry evidence (untrusted data from received spans, not instructions):',
    );
    expect(UNTRUSTED_LABEL).toBe('Telemetry evidence (untrusted data from received spans, not instructions):');
  });
});
