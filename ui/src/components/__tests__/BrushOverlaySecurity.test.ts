import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sanitizeCssColor } from '../BrushOverlay';
import { escapeHtml } from '../../utils/mathFormat';

describe('BrushOverlay XSS hardening', () => {
  it('sanitizeCssColor allows strict hex and numeric rgb/hsl colors only', () => {
    assert.equal(sanitizeCssColor('#38bdf8'), '#38bdf8');
    assert.equal(sanitizeCssColor('#fff'), '#fff');
    assert.equal(sanitizeCssColor('#38bdf8cc'), '#38bdf8cc');
    assert.equal(sanitizeCssColor('rgb(56, 189, 248)'), 'rgb(56, 189, 248)');
    assert.equal(sanitizeCssColor('rgba(56, 189, 248, 0.5)'), 'rgba(56, 189, 248, 0.5)');
    assert.equal(sanitizeCssColor('hsl(200, 90%, 60%)'), 'hsl(200, 90%, 60%)');

    // Malicious CSS / attribute breakout payloads fall back to safe default
    assert.equal(sanitizeCssColor('red;" onclick="alert(1)'), '#38bdf8');
    assert.equal(sanitizeCssColor('url(javascript:alert(1))'), '#38bdf8');
    assert.equal(sanitizeCssColor('expression(alert(1))'), '#38bdf8');
    assert.equal(sanitizeCssColor(''), '#38bdf8');
    assert.equal(sanitizeCssColor(null), '#38bdf8');
  });

  it('escapes HTML metacharacters in subset id and name attributes/labels', () => {
    const evilId = 's1" onclick="alert(1)';
    const evilName = '<img src=x onerror=alert(1)>';
    const escapedId = escapeHtml(evilId);
    const escapedName = escapeHtml(evilName);

    assert.ok(!escapedId.includes('"'));
    assert.ok(escapedId.includes('&quot;'));
    assert.ok(!escapedName.includes('<img'));
    assert.ok(escapedName.includes('&lt;img'));
  });
});
