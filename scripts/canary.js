const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const settingsModel = require('../settings.js');

const root = path.join(__dirname, '..');
const artifactsDir = path.join(root, 'canary-artifacts');
const watchUrl = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
const shortsUrl = 'https://www.youtube.com/shorts/HRLlS6V96kA';
const shortsProgressSelectors = [
  '#shorts-player .ytProgressBarLineHost',
  '#shorts-container .ytwDesktopShortsPlayerControlsHost .ytProgressBarLineHost'
];
const embedPageUrl = 'https://ytoc-canary.test/embed-check';
const embedUrl = 'https://www.youtube.com/embed/aqz-KE-bpKQ';
const watchSelectors = [
  '.ytp-chrome-bottom',
  '.ytp-progress-bar-container',
  '.ytp-progress-bar',
  '.ytp-play-progress',
  '.ytp-scrubber-button',
  '.ytp-play-button',
  '.ytp-time-display',
  '.ytp-time-current',
  '.ytp-time-duration',
  '.ytp-right-controls',
  '.ytp-settings-button'
];
const modernWatchSelectors = ['.ytp-volume-area', '.ytp-time-wrapper'];
const embedProgressSelectors = [
  '.ytp-progress-bar',
  '.ytProgressBarLineHost',
  '.ytChapteredProgressBarHost'
];
const miniSelectors = [
  '.ytp-miniplayer-ui',
  '.ytp-miniplayer-close-button',
  '.ytp-play-button',
  '.ytp-progress-bar-container',
  '.ytp-progress-list'
];
const miniStyleChecks = [
  'Round miniplayer button backgrounds',
  'No dark box behind the miniplayer time',
  'Large progress-bar height',
  'Progress bar on the miniplayer bottom edge'
];
const expectedTransparent = 'rgba(0, 0, 0, 0)';
const expectedYellow = 'rgb(255, 212, 0)';
const expectedProgressHeight = '12px';
const expectedPillBackground = `rgba(0, 0, 0, ${settingsModel.DEFAULTS.overlayOpacity})`;

function createScenario(name, url) {
  return {
    name,
    url,
    variant: 'unknown',
    playability: 'not checked',
    readiness: 'INCONCLUSIVE',
    reason: '',
    checks: [],
    missingSelectors: [],
    selectorsAssessed: false,
    screenshot: ''
  };
}

function record(scenario, check, status, details = '') {
  scenario.checks.push({ check, status, details });
  const suffix = details ? ` — ${details}` : '';
  console.log(`[${scenario.name}] ${status}: ${check}${suffix}`);
}

function addMissingSelector(scenario, selector) {
  if (!scenario.missingSelectors.includes(selector)) {
    scenario.missingSelectors.push(selector);
  }
}

async function acceptConsentIfPresent(scope) {
  if (!scope.url().includes('consent.youtube.com')) return;

  const candidates = [
    scope.locator('#introAgreeButton'),
    scope.getByRole('button', { name: /accept all/i }),
    scope.locator('button[aria-label*="Accept all" i]')
  ];
  for (const candidate of candidates) {
    try {
      if (!(await candidate.count())) continue;
      await candidate.first().click({ timeout: 5000 });
      await scope.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
      return;
    } catch {
      continue;
    }
  }
}

async function waitForWatchControls(page) {
  try {
    const handle = await page.waitForFunction(() => {
      const player = document.querySelector('#movie_player');
      const controls = player?.querySelector('.ytp-chrome-bottom');
      if (controls) return { state: 'ready', reason: '' };
      return false;
    }, null, { timeout: 30000, polling: 250 });
    return await handle.jsonValue();
  } catch (error) {
    if (error.name === 'TimeoutError' || /timeout/i.test(error.message)) {
      return { state: 'inconclusive', reason: '#movie_player .ytp-chrome-bottom did not appear within 30 seconds' };
    }
    throw error;
  }
}

async function waitForEmbedFrame(page) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const frame = page.frames().find(candidate => {
      if (candidate === page.mainFrame()) return false;
      try {
        const url = new URL(candidate.url());
        return url.hostname.endsWith('youtube.com')
          && (url.pathname.startsWith('/embed/') || url.hostname === 'consent.youtube.com');
      } catch {
        return false;
      }
    });
    if (frame) {
      await acceptConsentIfPresent(frame);
      try {
        const state = await frame.evaluate(() => {
          const player = document.querySelector('#movie_player');
          if (player) return { state: 'ready', reason: '' };
          return { state: 'waiting', reason: '' };
        });
        if (state.state !== 'waiting') return { frame, ...state };
      } catch {
        return {
          frame,
          state: 'inconclusive',
          reason: 'Embed frame navigated or became unavailable before #movie_player appeared'
        };
      }
    }
    await page.waitForTimeout(250);
  }
  return { frame: null, state: 'inconclusive', reason: 'YouTube embed frame or controls did not appear within 30 seconds' };
}

async function waitForEmbedControls(frame) {
  const player = frame.locator('#movie_player');
  const hasProgress = await frame.evaluate(selectors =>
    selectors.some(selector => document.querySelector(selector)), embedProgressSelectors);
  const playerClass = await player.getAttribute('class') || '';
  const activated = !hasProgress && playerClass.includes('unstarted-mode');

  if (activated) {
    try {
      await player.click({ force: true, timeout: 5000 });
    } catch {
      // A control overlay can intercept the center click while controls initialize.
    }
  }

  try {
    const handle = await frame.waitForFunction(() => {
      const hasProgress = [
        '.ytp-progress-bar',
        '.ytProgressBarLineHost',
        '.ytChapteredProgressBarHost'
      ].some(selector => document.querySelector(selector));
      if (hasProgress) return { state: 'ready', reason: '' };
      return false;
    }, null, { timeout: 10000, polling: 250 });
    const result = await handle.jsonValue();
    if (activated) {
      await frame.evaluate(() => document.querySelector('#movie_player video')?.pause()).catch(() => {});
    }
    return { ...result, activated };
  } catch (error) {
    if (error.name === 'TimeoutError' || /timeout/i.test(error.message)) {
      const controlsPresent = await frame.evaluate(() => [
        '#player-controls',
        '.ytp-chrome-bottom',
        '.ytp-chrome-controls',
        '.ytp-progress-bar-container'
      ].some(selector => document.querySelector(selector)));
      if (controlsPresent) return { state: 'ready', reason: '', activated };
      return {
        state: 'inconclusive',
        reason: 'Embed controls did not appear within 10 seconds after the player loaded',
        activated
      };
    }
    throw error;
  }
}

async function recordInconclusiveWatch(page, scenario, reason) {
  scenario.readiness = 'INCONCLUSIVE';
  scenario.reason = reason;
  const player = page.locator('#movie_player');
  if (await player.count()) {
    scenario.variant = await player.evaluate(element =>
      element.classList.contains('ytp-delhi-modern') ? 'modern' : 'classic'
    );
    record(scenario, 'Player variant', 'PASS', scenario.variant);
  } else {
    scenario.variant = 'unknown (player unavailable)';
    record(scenario, 'Player variant', 'INCONCLUSIVE', scenario.variant);
  }
  record(scenario, 'Player controls', 'INCONCLUSIVE', reason);
  const selectors = scenario.variant === 'modern'
    ? [...watchSelectors, ...modernWatchSelectors]
    : watchSelectors;
  for (const selector of selectors) {
    record(scenario, `Selector ${selector}`, 'INCONCLUSIVE', reason);
  }
  record(scenario, 'html[data-ytoc-enabled]', 'INCONCLUSIVE', reason);
  record(scenario, 'Yellow play-progress color', 'INCONCLUSIVE', reason);
  record(scenario, 'Large progress-bar height', 'INCONCLUSIVE', reason);
  record(scenario, 'Right-controls/pill background', 'INCONCLUSIVE', reason);
}

function recordInconclusiveEmbed(scenario, reason) {
  scenario.readiness = 'INCONCLUSIVE';
  scenario.reason = reason;
  scenario.selectorsAssessed = false;
  record(scenario, 'Embed player', 'INCONCLUSIVE', reason);
  record(scenario, 'Progress DOM variant', 'INCONCLUSIVE', reason);
  record(scenario, 'html[data-ytoc-enabled]', 'INCONCLUSIVE', reason);
}

function recordInconclusiveShorts(scenario, reason) {
  scenario.readiness = 'INCONCLUSIVE';
  scenario.reason = reason;
  scenario.selectorsAssessed = false;
  record(scenario, 'Shorts player', 'INCONCLUSIVE', reason);
  for (const selector of shortsProgressSelectors) {
    record(scenario, `Selector ${selector}`, 'INCONCLUSIVE', reason);
  }
  record(scenario, 'Active Shorts progress track', 'INCONCLUSIVE', reason);
  record(scenario, 'Default large Shorts progress-bar height', 'INCONCLUSIVE', reason);
  record(scenario, 'Shorts 24px seek area', 'INCONCLUSIVE', reason);
}

function recordInconclusiveShortsProgress(scenario, reason) {
  scenario.reason = reason;
  scenario.selectorsAssessed = false;
  record(scenario, 'Shorts video playback', 'INCONCLUSIVE', reason);
  for (const selector of shortsProgressSelectors) {
    record(scenario, `Selector ${selector}`, 'INCONCLUSIVE', reason);
  }
  record(scenario, 'Active Shorts progress track', 'INCONCLUSIVE', reason);
  record(scenario, 'Default large Shorts progress-bar height', 'INCONCLUSIVE', reason);
  record(scenario, 'Shorts 24px seek area', 'INCONCLUSIVE', reason);
}

async function recordShortsChecks(page, scenario) {
  let playerReady = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    playerReady = await page.waitForFunction(() => {
      const player = document.querySelector('#shorts-player');
      const rect = player?.getBoundingClientRect();
      return Boolean(rect && rect.width > 0 && rect.height > 0);
    }, null, { timeout: 5000, polling: 250 }).then(() => true).catch(() => false);
    if (playerReady) break;
    if (attempt < 2) {
      await page.mouse.move(640, 360);
      await page.mouse.wheel(0, 750);
      await page.waitForTimeout(1000);
    }
  }

  if (!playerReady) {
    recordInconclusiveShorts(scenario, '#shorts-player did not become visible');
    return;
  }

  scenario.variant = 'Shorts';
  scenario.readiness = 'PASS';
  record(scenario, 'Shorts player', 'PASS', '#shorts-player is visible');

  const video = page.locator('#shorts-player video').first();
  if (!(await video.count())) {
    recordInconclusiveShortsProgress(scenario, 'video did not appear in the visible Shorts player');
    return;
  }
  await video.evaluate(element => { element.muted = true; });
  if (await video.evaluate(element => element.paused || element.ended)) {
    const playButton = page.locator('#shorts-player .ytp-large-play-button').first();
    if (await playButton.isVisible().catch(() => false)) {
      await playButton.click({ timeout: 5000 }).catch(() => {});
    }
    if (await video.evaluate(element => element.paused || element.ended)) {
      await video.evaluate(element => element.play().catch(() => {}));
    }
  }
  const playing = await page.waitForFunction(() => {
    const videoElement = document.querySelector('#shorts-player video');
    return Boolean(videoElement && !videoElement.paused && !videoElement.ended);
  }, null, { timeout: 10000, polling: 250 }).then(() => true).catch(() => false);
  if (!playing) {
    recordInconclusiveShortsProgress(scenario, 'video did not start playing');
    return;
  }

  const playerBox = await page.locator('#shorts-player').boundingBox();
  if (playerBox) {
    await page.mouse.move(playerBox.x + playerBox.width / 2, playerBox.y + playerBox.height - 5);
  }

  let progressReady = false;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    progressReady = await page.waitForFunction(selectors => {
      const track = selectors
        .map(selector => document.querySelector(selector))
        .find(element => element && element.getBoundingClientRect().height > 0);
      return Boolean(track && track.getBoundingClientRect().height > 0);
    }, shortsProgressSelectors, { timeout: 2500, polling: 250 }).then(() => true).catch(() => false);
    if (progressReady) break;
    if (playerBox) await page.mouse.move(playerBox.x + playerBox.width / 2, playerBox.y + playerBox.height - 5);
  }

  scenario.selectorsAssessed = true;
  if (!progressReady) {
    for (const selector of shortsProgressSelectors) {
      addMissingSelector(scenario, selector);
      record(scenario, `Selector ${selector}`, 'FAIL', 'track did not appear in the visible Shorts player');
    }
    record(scenario, 'Active Shorts progress track', 'FAIL', 'track did not appear in the visible Shorts player');
    record(scenario, 'Default large Shorts progress-bar height', 'FAIL', 'track is unavailable');
    record(scenario, 'Shorts 24px seek area', 'FAIL', 'seek area is unavailable');
    return;
  }

  const progress = await page.evaluate(selectors => {
    const tracks = selectors.map(selector => document.querySelector(selector));
    const selectorIndex = tracks.findIndex(track => track && track.getBoundingClientRect().height > 0);
    const track = tracks[selectorIndex];
    const rect = track?.getBoundingClientRect();
    const seekArea = track?.closest('.ytPlayerProgressBarDragContainer');
    return {
      enabled: document.documentElement.hasAttribute('data-ytoc-enabled'),
      progressSize: document.documentElement.getAttribute('data-ytoc-progress'),
      selectorIndex,
      legacyTrackPresent: Boolean(tracks[0]),
      height: rect ? rect.height : null,
      computedHeight: track ? getComputedStyle(track).height : null,
      seekAreaHeight: seekArea ? seekArea.getBoundingClientRect().height : null
    };
  }, shortsProgressSelectors);
  const activeSelector = shortsProgressSelectors[progress.selectorIndex];
  record(
    scenario,
    `Selector ${activeSelector}`,
    'PASS',
    progress.legacyTrackPresent ? 'active Shorts progress track is present' : 'active Shorts progress track is present outside #shorts-player'
  );
  record(
    scenario,
    'Active Shorts progress track selector',
    'PASS',
    progress.legacyTrackPresent ? activeSelector : `YouTube currently places the active Shorts bar at ${activeSelector}`
  );
  record(
    scenario,
    'Active Shorts progress track',
    'PASS',
    `${activeSelector}; rendered height ${progress.height}px; seek area ${progress.seekAreaHeight}px`
  );
  const correctSeekArea = progress.seekAreaHeight === 24;
  record(
    scenario,
    'Shorts 24px seek area',
    correctSeekArea ? 'PASS' : 'FAIL',
    `expected 24px; got ${progress.seekAreaHeight}px`
  );
  const correctHeight = progress.enabled
    && progress.progressSize === 'large'
    && progress.height === Number.parseFloat(expectedProgressHeight);
  record(
    scenario,
    'Default large Shorts progress-bar height',
    correctHeight ? 'PASS' : 'FAIL',
    `expected enabled large setting and ${expectedProgressHeight}; got enabled=${progress.enabled}, size=${progress.progressSize}, height=${progress.height}px (computed ${progress.computedHeight})`
  );
}

async function recordWatchChecks(page, scenario) {
  const readiness = await waitForWatchControls(page);
  if (readiness.state !== 'ready') {
    await recordInconclusiveWatch(page, scenario, readiness.reason);
    return;
  }

  scenario.readiness = 'PASS';
  record(scenario, 'Player controls', 'PASS', '#movie_player .ytp-chrome-bottom appeared');
  const player = page.locator('#movie_player');
  scenario.variant = await player.evaluate(element =>
    element.classList.contains('ytp-delhi-modern') ? 'modern' : 'classic'
  );
  record(scenario, 'Player variant', 'PASS', scenario.variant);

  const selectors = scenario.variant === 'modern'
    ? [...watchSelectors, ...modernWatchSelectors]
    : watchSelectors;
  const selectorStates = await player.evaluate((element, required) =>
    Object.fromEntries(required.map(selector => {
      try {
        return [selector, Boolean(element.querySelector(selector))];
      } catch {
        return [selector, false];
      }
    })), selectors);

  for (const selector of selectors) {
    const present = selectorStates[selector];
    record(scenario, `Selector ${selector}`, present ? 'PASS' : 'FAIL', present ? 'present' : 'missing');
    if (!present) addMissingSelector(scenario, selector);
  }
  scenario.selectorsAssessed = true;

  try {
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-enabled'), null, {
      timeout: 10000,
      polling: 250
    });
  } catch {
    // The attribute check below records whether the extension applied.
  }
  const enabled = await page.locator('html').evaluate(element => element.hasAttribute('data-ytoc-enabled'));
  record(scenario, 'html[data-ytoc-enabled]', enabled ? 'PASS' : 'FAIL', enabled ? 'present' : 'missing');
  if (!enabled) addMissingSelector(scenario, 'html[data-ytoc-enabled]');

  const progressColorElement = player.locator('.ytp-play-progress');
  if (await progressColorElement.count()) {
    const color = await progressColorElement.evaluate(element => getComputedStyle(element).backgroundColor);
    record(
      scenario,
      'Yellow play-progress color',
      color === expectedYellow ? 'PASS' : 'FAIL',
      `expected ${expectedYellow}; got ${color}`
    );
  } else {
    record(scenario, 'Yellow play-progress color', 'FAIL', '.ytp-play-progress is missing');
  }

  const progressList = player.locator('.ytp-progress-list');
  if (await progressList.count()) {
    const height = await progressList.evaluate(element => getComputedStyle(element).height);
    record(
      scenario,
      'Large progress-bar height',
      height === expectedProgressHeight ? 'PASS' : 'FAIL',
      `expected ${expectedProgressHeight}; got ${height}`
    );
  } else {
    record(scenario, 'Large progress-bar height', 'FAIL', '.ytp-progress-list is missing');
    addMissingSelector(scenario, '.ytp-progress-list (style check)');
  }

  const backgroundSelector = scenario.variant === 'modern'
    ? '.ytp-right-controls'
    : '.ytp-chrome-bottom';
  const backgroundLabel = scenario.variant === 'modern'
    ? 'Modern right-controls/pill background'
    : 'Classic chrome-bottom background';
  const backgroundElement = player.locator(backgroundSelector);
  if (await backgroundElement.count()) {
    try {
      await page.waitForFunction(({ selector, expected }) => {
        const element = document.querySelector(`#movie_player ${selector}`);
        return element && getComputedStyle(element).backgroundColor === expected;
      }, { selector: backgroundSelector, expected: expectedPillBackground }, { timeout: 5000, polling: 100 });
    } catch {
      // The computed value below records a transition or style mismatch.
    }
    const color = await backgroundElement.evaluate(element => getComputedStyle(element).backgroundColor);
    record(
      scenario,
      'Right-controls/pill background',
      color === expectedPillBackground ? 'PASS' : 'FAIL',
      `${backgroundLabel}: expected ${expectedPillBackground}; got ${color}`
    );
  } else {
    record(scenario, 'Right-controls/pill background', 'FAIL', `${backgroundSelector} is missing`);
    addMissingSelector(scenario, `${backgroundSelector} (style check)`);
  }
}

async function recordProgressKeepsMovingCheck(page, scenario) {
  const player = page.locator('#movie_player');
  const video = player.locator('video').first();
  if (!(await video.count())) {
    record(scenario, 'Progress keeps moving with always show', 'INCONCLUSIVE', '#movie_player video is missing');
    return;
  }

  let playback;
  try {
    playback = await video.evaluate(async element => {
      element.muted = true;
      try {
        if (element.paused || element.ended) await element.play();
        return { playing: !element.paused && !element.ended, error: '' };
      } catch (error) {
        return { playing: false, error: error.message };
      }
    });

    const box = await player.boundingBox();
    if (box) {
      const viewport = page.viewportSize() || { width: 1280, height: 720 };
      const candidates = [
        { x: 1, y: viewport.height - 2 },
        { x: viewport.width - 2, y: viewport.height - 2 },
        { x: box.x - 2, y: box.y + box.height / 2 },
        { x: box.x + box.width + 2, y: box.y + box.height / 2 },
        { x: box.x + box.width / 2, y: box.y + box.height + 2 }
      ];
      const point = candidates.find(({ x, y }) =>
        x >= 0
        && x < viewport.width
        && y >= 0
        && y < viewport.height
        && (x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.height));
      if (point) await page.mouse.move(point.x, point.y);
    }

    const autohideSeen = await page.waitForFunction(
      () => document.querySelector('#movie_player')?.classList.contains('ytp-autohide'),
      null,
      { timeout: 6000, polling: 100 }
    ).then(() => true).catch(() => false);
    const readSample = () => page.evaluate(() => {
      const playerElement = document.querySelector('#movie_player');
      const videoElement = playerElement?.querySelector('video');
      return {
        timeText: playerElement?.querySelector('.ytp-time-current')?.textContent?.trim() ?? null,
        ariaValueNow: playerElement?.querySelector('.ytp-progress-bar')?.getAttribute('aria-valuenow') ?? null,
        currentTime: videoElement?.currentTime ?? null,
        paused: !videoElement || videoElement.paused || videoElement.ended
      };
    });
    const first = await readSample();
    await page.waitForTimeout(4000);
    const second = await readSample();
    const firstProgress = Number(first.ariaValueNow);
    const secondProgress = Number(second.ariaValueNow);
    const currentTimeDelta = Number(second.currentTime) - Number(first.currentTime);
    const hasProgressValues = Number.isFinite(firstProgress) && Number.isFinite(secondProgress);

    let status = 'INCONCLUSIVE';
    if (hasProgressValues && secondProgress > firstProgress) {
      status = 'PASS';
    } else if (Number.isFinite(currentTimeDelta) && currentTimeDelta > 2) {
      status = 'FAIL';
    }

    const details = [
      `autohide=${autohideSeen ? 'seen' : 'not seen within 6s'}`,
      `timeText ${JSON.stringify(first.timeText)} → ${JSON.stringify(second.timeText)}`,
      `aria-valuenow ${JSON.stringify(first.ariaValueNow)} → ${JSON.stringify(second.ariaValueNow)}`,
      `video.currentTime ${first.currentTime} → ${second.currentTime} (Δ${Number.isFinite(currentTimeDelta) ? currentTimeDelta.toFixed(1) : 'n/a'}s)`,
      `playing=${playback.playing && !first.paused && !second.paused}`,
      playback.error ? `play error=${playback.error}` : ''
    ].filter(Boolean).join('; ');
    record(scenario, 'Progress keeps moving with always show', status, details);
  } catch (error) {
    record(scenario, 'Progress keeps moving with always show', 'INCONCLUSIVE', error.message);
  }
}

async function recordThinProgressBarCheck(page, scenario, worker) {
  const check = 'Thin progress bar moves while controls hide';
  const player = page.locator('#movie_player');
  const video = player.locator('video').first();
  if (!(await video.count())) {
    record(scenario, check, 'INCONCLUSIVE', '#movie_player video is missing');
    return;
  }

  try {
    await worker.evaluate(() => new Promise(resolve => {
      chrome.storage.sync.set({
        alwaysShowControls: false,
        thinProgressBar: true,
        thinProgressTime: false
      }, resolve);
    }));
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-thin-progress')
      && !document.documentElement.hasAttribute('data-ytoc-always-show'), null, { timeout: 10000 });
    await page.waitForFunction(
      () => !document.documentElement.hasAttribute('data-ytoc-hint-preview'),
      null,
      { timeout: 10000 }
    );

    const playback = await video.evaluate(async element => {
      element.muted = true;
      try {
        if (element.paused || element.ended) await element.play();
        return { playing: !element.paused && !element.ended, error: '' };
      } catch (error) {
        return { playing: false, error: error.message };
      }
    });

    const box = await player.boundingBox();
    if (box) {
      const viewport = page.viewportSize() || { width: 1280, height: 720 };
      const candidates = [
        { x: 1, y: viewport.height - 2 },
        { x: viewport.width - 2, y: viewport.height - 2 },
        { x: box.x - 2, y: box.y + box.height / 2 },
        { x: box.x + box.width + 2, y: box.y + box.height / 2 },
        { x: box.x + box.width / 2, y: box.y + box.height + 2 }
      ];
      const point = candidates.find(({ x, y }) =>
        x >= 0
        && x < viewport.width
        && y >= 0
        && y < viewport.height
        && (x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.height));
      if (point) await page.mouse.move(point.x, point.y);
    }

    const autohideSeen = await page.waitForFunction(
      () => document.querySelector('#movie_player')?.classList.contains('ytp-autohide'),
      null,
      { timeout: 6000, polling: 100 }
    ).then(() => true).catch(() => false);
    const barVisible = await page.waitForFunction(() => {
      const playerElement = document.querySelector('#movie_player');
      const bar = playerElement?.querySelector('.ytoc-thin-progress');
      const rect = bar?.getBoundingClientRect();
      return playerElement?.classList.contains('ytp-autohide')
        && bar
        && !bar.hidden
        && getComputedStyle(bar).display !== 'none'
        && rect.width > 0
        && rect.height > 0;
    }, null, { timeout: 1000, polling: 100 }).then(() => true).catch(() => false);
    const readSample = () => page.evaluate(() => {
      const playerElement = document.querySelector('#movie_player');
      const bar = playerElement?.querySelector('.ytoc-thin-progress');
      const play = bar?.querySelector('.ytoc-thin-progress-play');
      const rect = bar?.getBoundingClientRect();
      const videoElement = playerElement?.querySelector('video');
      return {
        visible: Boolean(
          bar
          && !bar.hidden
          && getComputedStyle(bar).display !== 'none'
          && rect.width > 0
          && rect.height > 0
        ),
        height: rect?.height ?? 0,
        playTransform: play?.style.transform ?? '',
        currentTime: videoElement?.currentTime ?? null,
        paused: !videoElement || videoElement.paused || videoElement.ended,
        hintPreview: document.documentElement.hasAttribute('data-ytoc-hint-preview')
      };
    });
    const first = await readSample();
    await page.waitForTimeout(4000);
    const second = await readSample();
    const firstScale = Number(/^scaleX\(([-\d.]+)\)$/.exec(first.playTransform)?.[1]);
    const secondScale = Number(/^scaleX\(([-\d.]+)\)$/.exec(second.playTransform)?.[1]);
    const currentTimeDelta = Number(second.currentTime) - Number(first.currentTime);
    let status = 'INCONCLUSIVE';
    if (autohideSeen && (!barVisible || !first.visible || !second.visible)) {
      status = 'FAIL';
    } else if (autohideSeen && Number.isFinite(firstScale) && secondScale > firstScale) {
      status = 'PASS';
    } else if (autohideSeen && Number.isFinite(currentTimeDelta) && currentTimeDelta > 2) {
      status = 'FAIL';
    }
    const details = [
      `autohide=${autohideSeen ? 'seen' : 'not seen within 6s'}`,
      `hintPreview=${first.hintPreview} → ${second.hintPreview}`,
      `visible=${first.visible} → ${second.visible}`,
      `height=${first.height}px → ${second.height}px`,
      `play scaleX=${Number.isFinite(firstScale) ? firstScale : first.playTransform} → ${Number.isFinite(secondScale) ? secondScale : second.playTransform}`,
      `video.currentTime ${first.currentTime} → ${second.currentTime} (Δ${Number.isFinite(currentTimeDelta) ? currentTimeDelta.toFixed(1) : 'n/a'}s)`,
      `playing=${playback.playing && !first.paused && !second.paused}`,
      playback.error ? `play error=${playback.error}` : ''
    ].filter(Boolean).join('; ');
    record(scenario, check, status, details);
  } catch (error) {
    record(scenario, check, 'INCONCLUSIVE', error.message);
  } finally {
    await worker.evaluate(() => new Promise(resolve => {
      chrome.storage.sync.set({ alwaysShowControls: true }, resolve);
    })).catch(() => {});
    await page.waitForFunction(
      () => document.documentElement.hasAttribute('data-ytoc-always-show'),
      null,
      { timeout: 10000 }
    ).catch(() => {});
  }
}

// The "i" shortcut sometimes has no effect right after the watch page loads,
// so wait for the video and retry instead of pressing once.
async function openMiniplayer(page) {
  const isMinimized = () => page.evaluate(() =>
    Boolean(document.querySelector('#movie_player.ytp-player-minimized .ytp-miniplayer-ui')));
  await page.waitForFunction(
    () => document.querySelector('#movie_player video')?.readyState >= 2,
    null,
    { timeout: 10000, polling: 250 }
  ).catch(() => {});

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await isMinimized()) return true;
    await page.keyboard.press('i');
    try {
      await page.waitForFunction(() =>
        Boolean(document.querySelector('#movie_player.ytp-player-minimized .ytp-miniplayer-ui')),
      null, { timeout: 5000, polling: 250 });
      return true;
    } catch (error) {
      if (error.name !== 'TimeoutError' && !/timeout/i.test(error.message)) throw error;
    }
  }
  return isMinimized();
}

function recordInconclusiveMini(scenario, reason) {
  scenario.readiness = 'INCONCLUSIVE';
  scenario.reason = reason;
  scenario.selectorsAssessed = false;
  record(scenario, 'Miniplayer', 'INCONCLUSIVE', reason);
  for (const check of miniStyleChecks) record(scenario, check, 'INCONCLUSIVE', reason);
}

// The miniplayer reuses #movie_player with a different layout: no pills, and the
// progress bar is a direct child pinned to the bottom edge.
async function recordMiniChecks(page, scenario, watch) {
  if (watch.readiness !== 'PASS') {
    recordInconclusiveMini(scenario, `watch player was not ready: ${watch.reason || 'unknown reason'}`);
    return;
  }

  // The first-video hint covers most of the miniplayer; let it finish so the screenshot shows the controls.
  await page.waitForFunction(
    () => !document.documentElement.hasAttribute('data-ytoc-hint-preview'),
    null,
    { timeout: 12000, polling: 250 }
  ).catch(() => {});

  const opened = await openMiniplayer(page);
  if (!opened) {
    recordInconclusiveMini(scenario, '#movie_player.ytp-player-minimized did not appear after pressing "i" 3 times');
    return;
  }

  scenario.readiness = 'PASS';
  scenario.variant = 'miniplayer';
  record(scenario, 'Miniplayer', 'PASS', '#movie_player.ytp-player-minimized appeared');

  const player = page.locator('#movie_player');
  const box = await player.boundingBox();
  if (box) {
    // Hover away from the buttons so the miniplayer UI fades in without a tooltip over it.
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.7);
    await page.mouse.move(box.x + box.width * 0.3 + 5, box.y + box.height * 0.7 + 5);
    await page.waitForTimeout(700);
  }

  for (const selector of miniSelectors) {
    const present = await player.locator(selector).count() > 0;
    record(scenario, `Selector ${selector}`, present ? 'PASS' : 'FAIL', present ? 'present' : 'missing');
    if (!present) addMissingSelector(scenario, selector);
  }
  scenario.selectorsAssessed = true;

  const styles = await player.evaluate(element => {
    const style = selector => {
      const target = element.querySelector(selector);
      return target ? getComputedStyle(target) : null;
    };
    const playerBox = element.getBoundingClientRect();
    const bar = element.querySelector('.ytp-progress-bar-container');
    const barBox = bar?.getBoundingClientRect();
    return {
      closeRadius: style('.ytp-miniplayer-close-button')?.borderRadius ?? null,
      playRadius: style('.ytp-play-button')?.borderRadius ?? null,
      timeWrapper: style('.ytp-time-wrapper')?.backgroundColor ?? null,
      progressHeight: style('.ytp-progress-list')?.height ?? null,
      barBottomOffset: barBox ? Math.round(playerBox.bottom - barBox.bottom) : null,
      barInsidePlayer: barBox ? barBox.top >= playerBox.top : null
    };
  });

  const roundButtons = styles.closeRadius === '50%' && styles.playRadius === '50%';
  record(
    scenario,
    'Round miniplayer button backgrounds',
    styles.closeRadius === null || styles.playRadius === null ? 'FAIL' : roundButtons ? 'PASS' : 'FAIL',
    `expected 50% for close and play; got ${styles.closeRadius} and ${styles.playRadius}`
  );
  // YouTube only renders the time wrapper in some miniplayer variants.
  record(
    scenario,
    'No dark box behind the miniplayer time',
    styles.timeWrapper === null || styles.timeWrapper === expectedTransparent ? 'PASS' : 'FAIL',
    styles.timeWrapper === null
      ? '.ytp-time-wrapper is not rendered in this miniplayer'
      : `expected ${expectedTransparent}; got ${styles.timeWrapper}`
  );
  record(
    scenario,
    'Large progress-bar height',
    styles.progressHeight === expectedProgressHeight ? 'PASS' : 'FAIL',
    `expected ${expectedProgressHeight}; got ${styles.progressHeight}`
  );
  const barOnBottomEdge = styles.barBottomOffset === 0 && styles.barInsidePlayer === true;
  record(
    scenario,
    'Progress bar on the miniplayer bottom edge',
    barOnBottomEdge ? 'PASS' : 'FAIL',
    `expected bottom offset 0 inside the player; got offset ${styles.barBottomOffset}, inside ${styles.barInsidePlayer}`
  );
}

async function recordEmbedChecks(frame, scenario) {
  if (!(await frame.locator('#movie_player').count())) {
    recordInconclusiveEmbed(scenario, scenario.reason || '#movie_player did not appear in the YouTube frame');
    return;
  }

  scenario.readiness = 'PASS';
  record(scenario, 'Embed player', 'PASS', '#movie_player appeared in the embedded frame');
  const progressVariant = await frame.evaluate(selectors =>
    selectors.find(selector => document.querySelector(selector)) || '', embedProgressSelectors);
  scenario.selectorsAssessed = true;
  if (progressVariant) {
    scenario.variant = progressVariant;
    record(scenario, 'Progress DOM variant', 'PASS', progressVariant);
  } else {
    const alternatives = embedProgressSelectors.join(' or ');
    record(scenario, 'Progress DOM variant', 'FAIL', `none of ${alternatives} is present`);
    addMissingSelector(scenario, `one of ${alternatives}`);
  }

  try {
    await frame.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-enabled'), null, {
      timeout: 10000,
      polling: 250
    });
  } catch {
    // The attribute check below records whether the extension applied.
  }
  const enabled = await frame.locator('html')
    .evaluate(element => element.hasAttribute('data-ytoc-enabled'));
  record(scenario, 'html[data-ytoc-enabled]', enabled ? 'PASS' : 'FAIL', enabled ? 'present' : 'missing');
  if (!enabled) addMissingSelector(scenario, 'html[data-ytoc-enabled]');
}

async function saveScreenshot(scope, fallbackPage, selector, filePath, scenario) {
  try {
    const element = scope?.locator(selector);
    let playerScreenshot = false;
    if (element && await element.count() && await element.first().isVisible()) {
      try {
        await element.first().screenshot({ path: filePath, timeout: 15000 });
        playerScreenshot = true;
      } catch {
        // Fall back to the page when YouTube hides or replaces the player element.
      }
    }
    if (!playerScreenshot) await fallbackPage.screenshot({ path: filePath, timeout: 15000 });

    scenario.screenshot = path.relative(root, filePath);
    record(
      scenario,
      'Screenshot',
      'PASS',
      playerScreenshot ? scenario.screenshot : `player element unavailable; captured page screenshot: ${scenario.screenshot}`
    );
  } catch (error) {
    scenario.screenshot = path.relative(root, filePath);
    record(scenario, 'Screenshot', 'INCONCLUSIVE', error.message);
  }
}

async function probePlayability(scope, scenario) {
  if (!scope) {
    scenario.playability = 'inconclusive: player frame unavailable';
    return;
  }

  let reason;
  try {
    reason = await scope.evaluate(() => {
      const text = document.body?.innerText || '';
      if (/confirm\s+you(?:['’]re|\s+are)\s+not\s+a\s+bot|sign\s+in\s+to\s+confirm/i.test(text)) {
        return 'YouTube bot/sign-in wall text detected';
      }
      if (document.querySelector('.ytp-error')) return '.ytp-error present';

      const errorRenderer = document.querySelector('yt-playability-error-supported-renderers');
      if (errorRenderer) {
        const style = getComputedStyle(errorRenderer);
        const rect = errorRenderer.getBoundingClientRect();
        if (
          style.display !== 'none'
          && style.visibility !== 'hidden'
          && Number(style.opacity) !== 0
          && rect.width > 0
          && rect.height > 0
        ) {
          return 'yt-playability-error-supported-renderers visible';
        }
      }
      return '';
    });
  } catch (error) {
    scenario.playability = `inconclusive: playability probe failed: ${error.message}`;
    return;
  }

  const blocked = Boolean(reason);
  scenario.playability = blocked ? `blocked: ${reason}` : 'ok';
  if (!blocked) return;

  const styleChecks = new Set([
    'Yellow play-progress color',
    'Large progress-bar height',
    'Shorts player',
    'Shorts video playback',
    'Active Shorts progress track',
    'Active Shorts progress track selector',
    'Shorts 24px seek area',
    'Default large Shorts progress-bar height',
    'Right-controls/pill background',
    'Thin progress bar moves while controls hide',
    ...miniStyleChecks
  ]);
  for (const check of scenario.checks) {
    const isSelectorOrStyleCheck = check.check.startsWith('Selector ')
      || check.check === 'Progress DOM variant'
      || check.check === 'html[data-ytoc-enabled]'
      || styleChecks.has(check.check);
    if (check.status !== 'FAIL' || !isSelectorOrStyleCheck) continue;

    check.status = 'INCONCLUSIVE';
    check.details = `blocked: ${check.details}`;
    console.log(`[${scenario.name}] INCONCLUSIVE: ${check.check} — ${check.details}`);
  }
  console.warn(`::warning::${scenario.name} YouTube playability blocked: ${reason}`);
}

function buildReport(scenarios, runnerError) {
  const lines = [
    '# YouTube live canary report',
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
    'Settings: watch and embed checks cover always-show and thin-progress modes, large progress bar and yellow highlight; the Shorts check uses RECOMMENDED defaults.',
    ''
  ];

  if (runnerError) {
    lines.push('## Runner error', '', '```text', runnerError, '```', '');
  }

  for (const scenario of scenarios) {
    lines.push(
      `## ${scenario.name}`,
      '',
      `- URL: ${scenario.url}`,
      `- Player variant: ${scenario.variant}`,
      `- Playability: ${scenario.playability}`,
      ...(scenario.playability.startsWith('blocked:')
        ? ["- Note: DOM checks ran against the hidden player behind YouTube's bot wall; visual result not verified."]
        : []),
      `- Readiness: ${scenario.readiness}${scenario.reason ? ` — ${scenario.reason}` : ''}`,
      `- Screenshot: \`${scenario.screenshot || 'not captured'}\``,
      '',
      '| Check | Result | Details |',
      '|---|---|---|'
    );
    for (const check of scenario.checks) {
      const details = (check.details || '').replaceAll('|', '\\|').replaceAll('\n', ' ');
      lines.push(`| ${check.check} | ${check.status} | ${details} |`);
    }
    lines.push(
      '',
      `Missing selectors: ${scenario.missingSelectors.length
        ? scenario.missingSelectors.map(selector => `\`${selector}\``).join(', ')
        : scenario.selectorsAssessed
          ? 'None'
          : `Not assessed (INCONCLUSIVE${scenario.reason ? `: ${scenario.reason}` : ''})`}`,
      ''
    );
  }
  return `${lines.join('\n')}\n`;
}

async function main() {
  fs.mkdirSync(artifactsDir, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ytoc-canary-'));
  const watch = createScenario('Watch page', watchUrl);
  const mini = createScenario('Miniplayer', watchUrl);
  const embed = createScenario('Embedded player', embedUrl);
  const shorts = createScenario('Shorts player', shortsUrl);
  const scenarios = [watch, mini, embed, shorts];
  let context;
  let runnerError = '';

  try {
    const options = {
      args: [
        `--disable-extensions-except=${root}`,
        `--load-extension=${root}`
      ]
    };
    if (process.env.CI) {
      options.channel = 'chromium';
      options.headless = true;
    } else {
      options.headless = false;
    }

    context = await chromium.launchPersistentContext(profile, options);
    let worker = context.serviceWorkers()[0];
    if (!worker) worker = await context.waitForEvent('serviceworker');
    const canarySettings = {
      ...settingsModel.DEFAULTS,
      alwaysShowControls: true,
      progressBarSize: 'large',
      highlightColor: 'yellow'
    };
    await worker.evaluate(settings => new Promise(resolve => {
      chrome.storage.sync.set(settings, resolve);
    }), canarySettings);
    await worker.evaluate(() => new Promise(resolve => {
      chrome.storage.local.set({ playerHintPending: false }, resolve);
    }));

    const watchPage = await context.newPage();
    await watchPage.setViewportSize({ width: 1280, height: 720 });
    let watchNavigationError = '';
    try {
      await watchPage.goto(watchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await acceptConsentIfPresent(watchPage);
    } catch (error) {
      watchNavigationError = error.message;
    }
    if (watchNavigationError) {
      await recordInconclusiveWatch(
        watchPage,
        watch,
        `watch navigation did not complete: ${watchNavigationError}`
      );
    } else {
      await recordWatchChecks(watchPage, watch);
    }
    await probePlayability(watchPage, watch);
    if (!watch.playability.startsWith('blocked:')) {
      await recordProgressKeepsMovingCheck(watchPage, watch);
      await recordThinProgressBarCheck(watchPage, watch, worker);
    }
    await saveScreenshot(watchPage, watchPage, '#movie_player', path.join(artifactsDir, 'watch-player.png'), watch);

    try {
      await recordMiniChecks(watchPage, mini, watch);
    } catch (error) {
      recordInconclusiveMini(mini, `miniplayer check did not complete: ${error.message}`);
    }
    await probePlayability(watchPage, mini);
    await saveScreenshot(watchPage, watchPage, '#movie_player', path.join(artifactsDir, 'mini-player.png'), mini);

    const embedPage = await context.newPage();
    await embedPage.setViewportSize({ width: 1280, height: 720 });
    await embedPage.route('https://ytoc-canary.test/**', route => route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><head><meta charset="utf-8"><style>html,body,iframe{margin:0;width:100%;height:100%;border:0}</style></head><body><iframe src="${embedUrl}" allow="autoplay; encrypted-media; picture-in-picture; web-share" allowfullscreen></iframe></body></html>`
    }));

    let embedFrame = null;
    try {
      await embedPage.goto(embedPageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const result = await waitForEmbedFrame(embedPage);
      embedFrame = result.frame;
      if (result.state === 'ready') {
        const controls = await waitForEmbedControls(embedFrame);
        if (controls.activated) {
          record(embed, 'Embedded player activation', 'PASS', 'activated the unstarted player to render its controls');
        } else {
          record(embed, 'Embedded player activation', 'PASS', 'controls were already available');
        }
        if (controls.state === 'ready') {
          await recordEmbedChecks(embedFrame, embed);
        } else {
          embed.reason = controls.reason;
          recordInconclusiveEmbed(embed, controls.reason);
        }
      } else {
        embed.reason = result.reason;
        recordInconclusiveEmbed(embed, result.reason);
      }
    } catch (error) {
      embed.reason = `embed navigation/check did not complete: ${error.message}`;
      recordInconclusiveEmbed(embed, embed.reason);
    }
    await probePlayability(embedFrame, embed);
    await saveScreenshot(
      embedFrame,
      embedPage,
      '.player',
      path.join(artifactsDir, 'embed-player.png'),
      embed
    );

    await worker.evaluate(settings => new Promise(resolve => {
      chrome.storage.sync.set(settings, resolve);
    }), settingsModel.DEFAULTS);
    const shortsPage = await context.newPage();
    await shortsPage.setViewportSize({ width: 1280, height: 720 });
    let shortsNavigationError = '';
    try {
      await shortsPage.goto(shortsUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await acceptConsentIfPresent(shortsPage);
    } catch (error) {
      shortsNavigationError = error.message;
    }
    if (shortsNavigationError) {
      recordInconclusiveShorts(shorts, `Shorts navigation did not complete: ${shortsNavigationError}`);
    } else {
      await recordShortsChecks(shortsPage, shorts);
    }
    await probePlayability(shortsPage, shorts);
    await saveScreenshot(
      shortsPage,
      shortsPage,
      '#shorts-player',
      path.join(artifactsDir, 'shorts-player.png'),
      shorts
    );
  } catch (error) {
    runnerError = error.stack || String(error);
    console.error(`CANARY RUNNER FAILED: ${runnerError}`);
  } finally {
    if (context) await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }

  if (runnerError) {
    for (const scenario of scenarios) {
      if (!scenario.checks.length) {
        record(scenario, 'Canary runner', 'FAIL', 'Browser or extension setup failed');
      }
    }
  }

  for (const scenario of scenarios) {
    if (
      scenario.checks.some(check => check.status === 'INCONCLUSIVE')
      && !scenario.playability.startsWith('blocked:')
    ) {
      console.warn(`::warning::${scenario.name} canary is INCONCLUSIVE: ${scenario.reason || 'one or more checks could not be assessed'}`);
    }
  }

  const report = buildReport(scenarios, runnerError);
  const reportPath = path.join(artifactsDir, 'report.md');
  fs.writeFileSync(reportPath, report);
  console.log(`\n${report}`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  }

  const failed = Boolean(runnerError)
    || scenarios.some(scenario => scenario.checks.some(check => check.status === 'FAIL'));
  process.exitCode = failed ? 1 : 0;
}

main().catch(error => {
  console.error(`CANARY RUNNER FAILED: ${error.stack || error}`);
  process.exitCode = 1;
});
