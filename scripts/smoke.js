// End-to-end smoke test: loads the extension in Chromium, verifies the content
// script reacts to settings changes made through the real popup UI.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const extensionVersion = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')).version;
const featureVersion = extensionVersion.split('.').slice(0, 2).join('.');
// Chrome reports command shortcuts with macOS key glyphs on Darwin.
const isMac = process.platform === 'darwin';
const cycleShortcutLabel = isMac ? '⌥⇧J' : 'Alt+Shift+J';
const toggleShortcutKeys = isMac ? ['⌥', '⇧', 'Y'] : ['Alt', 'Shift', 'Y'];
const fixture = fs.readFileSync(path.join(root, 'test/fixtures/player.html'), 'utf8');
const thinProgressVideo = fs.readFileSync(path.join(root, 'test/fixtures/thin-progress.webm'));
const modernFixture = fs.readFileSync(path.join(root, 'test/fixtures/player-modern.html'), 'utf8');
const miniFixture = fs.readFileSync(path.join(root, 'test/fixtures/player-mini.html'), 'utf8');
const embedLineFixture = fs.readFileSync(path.join(root, 'test/fixtures/embed-line.html'), 'utf8');
const embedFixture = fs.readFileSync(path.join(root, 'test/fixtures/embed.html'), 'utf8');
const ratePromptReviewsUrl = 'https://chromewebstore.google.com/detail/dcmmcbdcbpaoefhnlogalnfnnmjolfbh/reviews';

async function assertHeaderLayout(
  popup,
  { ratePromptVisible = false, whatsNewVisible = false } = {}
) {
  const locales = fs.readdirSync(path.join(root, '_locales'), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  if (locales.length !== 18) {
    fail(`expected 18 locales for header geometry checks, found ${locales.length}`);
  }

  const original = await popup.evaluate(() => ({
    eyebrow: document.querySelector('.eyebrow').textContent,
    heading: document.querySelector('h1').textContent,
    direction: document.documentElement.dir,
    lang: document.documentElement.lang,
    whatsNewTitle: document.getElementById('whatsNewTitle').textContent,
    whatsNewBody: document.querySelector('#whatsNew .popup-banner-copy p').textContent,
    whatsNewDismiss: document.getElementById('whatsNewDismiss').textContent,
    ratePromptHidden: document.getElementById('ratePrompt').hidden,
    ratePromptTitle: document.getElementById('ratePromptTitle').textContent,
    ratePromptBody: document.querySelector('#ratePrompt .popup-banner-copy p').textContent,
    ratePromptRate: document.getElementById('ratePromptRate').textContent,
    ratePromptDismiss: document.getElementById('ratePromptDismiss').textContent,
    whatsNewHidden: document.getElementById('whatsNew').hidden,
    customizeOpen: document.querySelector('details.customize').open,
    localizedText: Array.from(document.querySelectorAll('[data-i18n]'), element => element.textContent)
  }));
  const heights = [];
  const tooTall = [];
  const tooWide = [];
  try {
    for (const locale of locales) {
      const messages = JSON.parse(fs.readFileSync(
        path.join(root, '_locales', locale, 'messages.json'),
        'utf8'
      ));
      const header = {
        eyebrow: messages.eyebrow.message,
        heading: messages.headerTitle.message,
        direction: locale === 'ar' ? 'rtl' : 'ltr',
        lang: locale.replace('_', '-'),
        whatsNewTitle: messages.whatsNewTitle.message.replace('$VERSION$', featureVersion),
        whatsNewBody: messages.whatsNewBody.message,
        whatsNewDismiss: messages.whatsNewDismiss.message,
        ratePromptTitle: messages.ratePromptTitle.message,
        ratePromptBody: messages.ratePromptBody.message,
        ratePromptRate: messages.ratePromptRate.message,
        ratePromptDismiss: messages.ratePromptDismiss.message,
        featureVersion,
        messages,
        ratePromptVisible,
        whatsNewVisible
      };
      const actual = await popup.evaluate(async ({
        eyebrow,
        heading,
        direction,
        lang,
        whatsNewTitle,
        whatsNewBody,
        whatsNewDismiss,
        ratePromptTitle,
        ratePromptBody,
        ratePromptRate,
        ratePromptDismiss,
        featureVersion,
        messages,
        ratePromptVisible: showRatePrompt,
        whatsNewVisible: showWhatsNew
      }) => {
        document.documentElement.dir = direction;
        document.documentElement.lang = lang;
        document.querySelectorAll('[data-i18n]').forEach(element => {
          const message = messages[element.dataset.i18n]?.message;
          if (message) element.textContent = message.replace('$VERSION$', featureVersion);
        });
        document.querySelector('.eyebrow').textContent = eyebrow;
        document.querySelector('h1').textContent = heading;
        document.querySelector('details.customize').open = false;
        const ratePrompt = document.getElementById('ratePrompt');
        ratePrompt.hidden = !showRatePrompt;
        const whatsNew = document.getElementById('whatsNew');
        whatsNew.hidden = !showWhatsNew;
        if (showWhatsNew) {
          ratePrompt.hidden = true;
          document.querySelector('details.customize').open = false;
          document.getElementById('whatsNewTitle').textContent = whatsNewTitle;
          document.querySelector('#whatsNew .popup-banner-copy p').textContent = whatsNewBody;
          document.getElementById('whatsNewDismiss').textContent = whatsNewDismiss;
        }
        if (showRatePrompt) {
          whatsNew.hidden = true;
          document.querySelector('details.customize').open = false;
          document.getElementById('ratePromptTitle').textContent = ratePromptTitle;
          document.querySelector('#ratePrompt .popup-banner-copy p').textContent = ratePromptBody;
          document.getElementById('ratePromptRate').textContent = ratePromptRate;
          document.getElementById('ratePromptDismiss').textContent = ratePromptDismiss;
        }
        await document.fonts.ready;
        await new Promise(resolve => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        });

        const rect = element => {
          const { top, right, bottom, left } = element.getBoundingClientRect();
          return { top, right, bottom, left };
        };
        const eyebrowElement = document.querySelector('.eyebrow');
        const headingElement = document.querySelector('h1');
        return {
          eyebrow: rect(eyebrowElement),
          heading: rect(headingElement),
          toggle: rect(document.querySelector('.switch')),
          eyebrowOverflow: eyebrowElement.scrollWidth > eyebrowElement.clientWidth + 1,
          headingOverflow: headingElement.scrollWidth > headingElement.clientWidth + 1,
          clientWidth: document.documentElement.clientWidth,
          scrollWidth: Math.max(
            document.documentElement.scrollWidth,
            document.body.scrollWidth
          ),
          height: document.documentElement.scrollHeight
        };
      }, header);
      const overlapsToggle = element => element.left < actual.toggle.right
        && element.right > actual.toggle.left
        && element.top < actual.toggle.bottom
        && element.bottom > actual.toggle.top;
      if (overlapsToggle(actual.eyebrow) || actual.eyebrowOverflow) {
        fail(`${locale} eyebrow overlaps the toggle or overflows its column`);
      }
      if (overlapsToggle(actual.heading) || actual.headingOverflow) {
        fail(`${locale} heading overlaps the toggle or overflows its column`);
      }
      if (actual.height > 600) {
        tooTall.push(`${locale}=${actual.height}px`);
      }
      if (actual.scrollWidth > actual.clientWidth + 1) {
        tooWide.push(`${locale}=${actual.scrollWidth}/${actual.clientWidth}px`);
      }
      heights.push({ locale, height: actual.height });
    }
    {
      const banner = whatsNewVisible ? "What's new" : 'rating';
      console.log(`Popup height and header geometry passed${ratePromptVisible || whatsNewVisible ? ` with ${banner} banner` : ''}: ${heights
        .map(({ locale, height }) => `${locale}=${height}px`).join(', ')}`);
      if (tooTall.length) {
        const bannerText = ratePromptVisible || whatsNewVisible ? ` with ${banner} banner` : '';
        fail(`expected popup heights${bannerText} at most 600px, got ${tooTall.join(', ')}`);
      }
      if (tooWide.length) {
        fail(`expected popup width${ratePromptVisible || whatsNewVisible ? ` with ${banner} banner` : ''} to fit, got ${tooWide.join(', ')}`);
      }
    }
    return heights;
  } finally {
    await popup.evaluate(({
      eyebrow,
      heading,
      direction,
      lang,
      whatsNewTitle,
      whatsNewBody,
      whatsNewDismiss,
      ratePromptHidden,
      ratePromptTitle,
      ratePromptBody,
      ratePromptRate,
      ratePromptDismiss,
      whatsNewHidden,
      customizeOpen,
      localizedText
    }) => {
      document.querySelector('.eyebrow').textContent = eyebrow;
      document.querySelector('h1').textContent = heading;
      document.documentElement.dir = direction;
      document.documentElement.lang = lang;
      document.getElementById('whatsNewTitle').textContent = whatsNewTitle;
      document.querySelector('#whatsNew .popup-banner-copy p').textContent = whatsNewBody;
      document.getElementById('whatsNewDismiss').textContent = whatsNewDismiss;
      document.getElementById('ratePrompt').hidden = ratePromptHidden;
      document.getElementById('ratePromptTitle').textContent = ratePromptTitle;
      document.querySelector('#ratePrompt .popup-banner-copy p').textContent = ratePromptBody;
      document.getElementById('ratePromptRate').textContent = ratePromptRate;
      document.getElementById('ratePromptDismiss').textContent = ratePromptDismiss;
      document.getElementById('whatsNew').hidden = whatsNewHidden;
      document.querySelector('details.customize').open = customizeOpen;
      document.querySelectorAll('[data-i18n]').forEach((element, index) => {
        element.textContent = localizedText[index];
      });
    }, original);
  }
}

async function captureRatePromptScreenshots(popup, screenshotDir) {
  fs.mkdirSync(screenshotDir, { recursive: true });
  const original = await popup.evaluate(() => ({
    direction: document.documentElement.dir,
    lang: document.documentElement.lang,
    title: document.getElementById('ratePromptTitle').textContent,
    body: document.querySelector('#ratePrompt .popup-banner-copy p').textContent,
    rate: document.getElementById('ratePromptRate').textContent,
    dismiss: document.getElementById('ratePromptDismiss').textContent,
    promptHidden: document.getElementById('ratePrompt').hidden,
    whatsNewHidden: document.getElementById('whatsNew').hidden,
    customizeOpen: document.querySelector('details.customize').open
  }));
  const viewport = popup.viewportSize();

  try {
    await popup.setViewportSize({ width: 400, height: 600 });
    for (const locale of ['en', 'pl']) {
      const messages = JSON.parse(fs.readFileSync(
        path.join(root, '_locales', locale, 'messages.json'),
        'utf8'
      ));
      await popup.evaluate(({
        locale,
        title,
        body,
        rate,
        dismiss
      }) => {
        document.documentElement.dir = 'ltr';
        document.documentElement.lang = locale;
        document.getElementById('whatsNew').hidden = true;
        document.querySelector('details.customize').open = false;
        document.getElementById('ratePrompt').hidden = false;
        document.getElementById('ratePromptTitle').textContent = title;
        document.querySelector('#ratePrompt .popup-banner-copy p').textContent = body;
        document.getElementById('ratePromptRate').textContent = rate;
        document.getElementById('ratePromptDismiss').textContent = dismiss;
      }, {
        locale,
        title: messages.ratePromptTitle.message,
        body: messages.ratePromptBody.message,
        rate: messages.ratePromptRate.message,
        dismiss: messages.ratePromptDismiss.message
      });

      for (const scheme of ['light', 'dark']) {
        await popup.emulateMedia({ colorScheme: scheme });
        await popup.evaluate(() => new Promise(resolve => {
          document.fonts.ready.then(() => {
            requestAnimationFrame(() => requestAnimationFrame(resolve));
          });
        }));
        await popup.screenshot({
          path: path.join(screenshotDir, `rate-${locale}-${scheme}.png`),
          fullPage: true
        });
      }
    }
  } finally {
    await popup.evaluate(({
      direction,
      lang,
      title,
      body,
      rate,
      dismiss,
      promptHidden,
      whatsNewHidden,
      customizeOpen
    }) => {
      document.documentElement.dir = direction;
      document.documentElement.lang = lang;
      document.getElementById('ratePromptTitle').textContent = title;
      document.querySelector('#ratePrompt .popup-banner-copy p').textContent = body;
      document.getElementById('ratePromptRate').textContent = rate;
      document.getElementById('ratePromptDismiss').textContent = dismiss;
      document.getElementById('ratePrompt').hidden = promptHidden;
      document.getElementById('whatsNew').hidden = whatsNewHidden;
      document.querySelector('details.customize').open = customizeOpen;
    }, original);
    await popup.emulateMedia({ colorScheme: 'light' });
    if (viewport) await popup.setViewportSize(viewport);
  }
}

async function captureWhatsNewScreenshots(popup, screenshotDir) {
  fs.mkdirSync(screenshotDir, { recursive: true });
  const original = await popup.evaluate(() => ({
    direction: document.documentElement.dir,
    lang: document.documentElement.lang,
    title: document.getElementById('whatsNewTitle').textContent,
    body: document.querySelector('#whatsNew .popup-banner-copy p').textContent,
    dismiss: document.getElementById('whatsNewDismiss').textContent,
    whatsNewHidden: document.getElementById('whatsNew').hidden,
    ratePromptHidden: document.getElementById('ratePrompt').hidden,
    customizeOpen: document.querySelector('details.customize').open
  }));
  const viewport = popup.viewportSize();
  const captures = [
    { locale: 'en', scheme: 'light' },
    { locale: 'pl', scheme: 'light' },
    { locale: 'pl', scheme: 'dark' },
    { locale: 'de', scheme: 'light' }
  ];

  try {
    await popup.setViewportSize({ width: 400, height: 600 });
    for (const { locale, scheme } of captures) {
      const messages = JSON.parse(fs.readFileSync(
        path.join(root, '_locales', locale, 'messages.json'),
        'utf8'
      ));
      await popup.evaluate(({
        locale,
        title,
        body,
        dismiss
      }) => {
        document.documentElement.dir = 'ltr';
        document.documentElement.lang = locale;
        document.querySelector('details.customize').open = false;
        document.getElementById('ratePrompt').hidden = true;
        document.getElementById('whatsNew').hidden = false;
        document.getElementById('whatsNewTitle').textContent = title;
        document.querySelector('#whatsNew .popup-banner-copy p').textContent = body;
        document.getElementById('whatsNewDismiss').textContent = dismiss;
      }, {
        locale,
        title: messages.whatsNewTitle.message.replace('$VERSION$', featureVersion),
        body: messages.whatsNewBody.message,
        dismiss: messages.whatsNewDismiss.message
      });
      await popup.emulateMedia({ colorScheme: scheme });
      await popup.evaluate(() => new Promise(resolve => {
        document.fonts.ready.then(() => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        });
      }));
      await popup.screenshot({
        path: path.join(screenshotDir, `whatsnew-${locale}-${scheme}.png`),
        fullPage: true
      });
    }
  } finally {
    await popup.evaluate(({
      direction,
      lang,
      title,
      body,
      dismiss,
      whatsNewHidden,
      ratePromptHidden,
      customizeOpen
    }) => {
      document.documentElement.dir = direction;
      document.documentElement.lang = lang;
      document.getElementById('whatsNewTitle').textContent = title;
      document.querySelector('#whatsNew .popup-banner-copy p').textContent = body;
      document.getElementById('whatsNewDismiss').textContent = dismiss;
      document.getElementById('whatsNew').hidden = whatsNewHidden;
      document.getElementById('ratePrompt').hidden = ratePromptHidden;
      document.querySelector('details.customize').open = customizeOpen;
    }, original);
    await popup.emulateMedia({ colorScheme: 'light' });
    if (viewport) await popup.setViewportSize(viewport);
  }
}

async function setLocalStorage(page, values) {
  await page.evaluate(state => new Promise(resolve => {
    chrome.storage.local.set(state, resolve);
  }), values);
}

async function waitForRatePromptState(page, expected) {
  await page.waitForFunction(({ visible, shown, popupOpens }) => new Promise(resolve => {
    chrome.storage.local.get(['ratePromptShown', 'popupOpens'], stored => {
      const matchesShown = shown === null || stored.ratePromptShown === shown;
      const matchesOpens = popupOpens === null || stored.popupOpens === popupOpens;
      resolve(
        document.getElementById('ratePrompt').hidden === !visible
        && matchesShown
        && matchesOpens
      );
    });
  }), expected);
}

function fail(message) {
  console.error(`SMOKE FAILED: ${message}`);
  process.exit(1);
}

async function updateSyncSettings(worker, settings) {
  await worker.evaluate(values => new Promise(resolve => {
    chrome.storage.sync.set(values, resolve);
  }), settings);
}

async function assertThinProgressBehavior(page, worker) {
  await updateSyncSettings(worker, {
    alwaysShowControls: false,
    hideControls: true,
    thinProgressBar: true,
    thinProgressTime: false
  });
  await page.waitForFunction(() => {
    const video = document.querySelector('#movie_player video');
    return video?.readyState >= 1
      && Number.isFinite(video.duration)
      && video.duration > 0
      && video.buffered.length > 0;
  }, null, { timeout: 10000 });
  await page.evaluate(() => {
    const player = document.querySelector('#movie_player');
    const video = player.querySelector('video');
    video.muted = true;
    player.classList.add('ytp-autohide');
  });
  await page.waitForFunction(() => {
    const poster = document.querySelector('#movie_player .ytp-cued-thumbnail-overlay');
    const playButton = document.querySelector('#movie_player .ytp-large-play-button');
    return document.documentElement.hasAttribute('data-ytoc-hide-controls')
      && getComputedStyle(poster).visibility !== 'hidden'
      && getComputedStyle(poster).pointerEvents !== 'none'
      && getComputedStyle(playButton).visibility === 'hidden';
  });
  await page.locator('#movie_player').click({ position: { x: 24, y: 24 } });
  await page.waitForFunction(() => {
    const video = document.querySelector('#movie_player video');
    return !video.paused && video.currentTime > 0
      && !document.querySelector('#movie_player .ytp-cued-thumbnail-overlay');
  });
  await updateSyncSettings(worker, { hideControls: false });
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-hide-controls'));
  try {
    await page.waitForFunction(() => {
      const video = document.querySelector('#movie_player video');
      return video.currentTime >= 2 && video.currentTime < 3;
    }, null, { timeout: 10000 });
  } catch (error) {
    const state = await page.evaluate(() => {
      const video = document.querySelector('#movie_player video');
      return {
        duration: video.duration,
        currentTime: video.currentTime,
        readyState: video.readyState,
        networkState: video.networkState,
        seeking: video.seeking,
        paused: video.paused,
        buffered: Array.from({ length: video.buffered.length }, (_, index) => [
          video.buffered.start(index),
          video.buffered.end(index)
        ]),
        error: video.error?.message
      };
    });
    fail(`thin progress video did not reach the fixture time: ${JSON.stringify(state)} (${error.message})`);
  }
  await page.evaluate(() => document.querySelector('#movie_player video').pause());
  try {
    await page.waitForFunction(() => {
      const rootElement = document.documentElement;
      const bar = document.querySelector('#movie_player .ytoc-thin-progress');
      const video = document.querySelector('#movie_player video');
      const playMatch = /^scaleX\(([-\d.]+)\)$/.exec(
        bar?.querySelector('.ytoc-thin-progress-play')?.style.transform || ''
      );
      return rootElement.hasAttribute('data-ytoc-thin-progress')
        && !rootElement.hasAttribute('data-ytoc-always-show')
        && bar
        && !bar.hidden
        && getComputedStyle(bar).display !== 'none'
        && playMatch
        && Math.abs(Number(playMatch[1]) - video.currentTime / video.duration) < 0.001;
    }, null, { timeout: 5000 });
  } catch (error) {
    const state = await page.evaluate(() => {
      const rootElement = document.documentElement;
      const player = document.querySelector('#movie_player');
      const video = player?.querySelector('video');
      const bar = player?.querySelector('.ytoc-thin-progress');
      let bufferedEnd = 0;
      if (video) {
        for (let index = 0; index < video.buffered.length; index += 1) {
          if (video.currentTime >= video.buffered.start(index)
            && video.currentTime <= video.buffered.end(index)) {
            bufferedEnd = video.buffered.end(index);
            break;
          }
        }
      }
      return {
        visible: document.visibilityState,
        attributes: Array.from(rootElement.attributes, attribute => attribute.name),
        playerClass: player?.className,
        duration: video?.duration,
        currentTime: video?.currentTime,
        barHidden: bar?.hidden,
        barDisplay: bar && getComputedStyle(bar).display,
        playTransform: bar?.querySelector('.ytoc-thin-progress-play')?.style.transform,
        bufferTransform: bar?.querySelector('.ytoc-thin-progress-buffer')?.style.transform,
        expectedBuffer: video ? bufferedEnd / video.duration : null
      };
    });
    fail(`thin progress fixture did not reach the expected state: ${JSON.stringify(state)} (${error.message})`);
  }

  let state = await page.evaluate(() => {
    const bar = document.querySelector('#movie_player .ytoc-thin-progress');
    const video = document.querySelector('#movie_player video');
    let bufferedEnd = 0;
    for (let index = 0; index < video.buffered.length; index += 1) {
      if (video.currentTime >= video.buffered.start(index)
        && video.currentTime <= video.buffered.end(index)) {
        bufferedEnd = video.buffered.end(index);
        break;
      }
    }
    return {
      display: getComputedStyle(bar).display,
      playTransform: bar.querySelector('.ytoc-thin-progress-play').style.transform,
      bufferTransform: bar.querySelector('.ytoc-thin-progress-buffer').style.transform,
      currentTime: video.currentTime,
      duration: video.duration,
      expectedBuffer: bufferedEnd / video.duration,
      timeDisplay: getComputedStyle(bar.querySelector('.ytoc-thin-progress-time')).display
    };
  });
  const playScale = Number(/^scaleX\(([-\d.]+)\)$/.exec(state.playTransform)?.[1]);
  const bufferScale = Number(/^scaleX\(([-\d.]+)\)$/.exec(state.bufferTransform)?.[1]);
  if (state.display === 'none'
    || Math.abs(playScale - state.currentTime / state.duration) >= 0.001
    || Math.abs(bufferScale - state.expectedBuffer) >= 0.001
    || state.timeDisplay !== 'none') {
    fail(`expected a visible bar matching video progress and buffer, with hidden time label, got ${JSON.stringify(state)}`);
  }

  await updateSyncSettings(worker, { thinProgressTime: true });
  await page.waitForFunction(() => {
    const label = document.querySelector('#movie_player .ytoc-thin-progress-time');
    return document.documentElement.hasAttribute('data-ytoc-thin-progress-time')
      && label?.textContent === '0:02 / 0:05'
      && getComputedStyle(label).display !== 'none';
  }, null, { timeout: 5000 });

  await updateSyncSettings(worker, { thinProgressTime: false });
  await page.waitForFunction(() => {
    const label = document.querySelector('#movie_player .ytoc-thin-progress-time');
    return !document.documentElement.hasAttribute('data-ytoc-thin-progress-time')
      && getComputedStyle(label).display === 'none';
  }, null, { timeout: 5000 });

  await updateSyncSettings(worker, { alwaysShowControls: true });
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-always-show'));
  state = await page.locator('#movie_player .ytoc-thin-progress')
    .evaluate(bar => getComputedStyle(bar).display);
  if (state !== 'none') fail(`expected thin bar hidden with always-show enabled, got ${state}`);

  await updateSyncSettings(worker, {
    alwaysShowControls: false,
    thinProgressBar: false
  });
  await page.waitForFunction(() => {
    const bar = document.querySelector('#movie_player .ytoc-thin-progress');
    return !document.documentElement.hasAttribute('data-ytoc-thin-progress')
      && bar?.hidden;
  }, null, { timeout: 5000 });
  state = await page.locator('#movie_player .ytoc-thin-progress')
    .evaluate(bar => getComputedStyle(bar).display);
  if (state !== 'none') fail(`expected thin bar hidden when its option is off, got ${state}`);

  await updateSyncSettings(worker, {
    alwaysShowControls: false,
    thinProgressBar: true,
    thinProgressTime: false
  });
  await page.waitForFunction(() =>
    document.documentElement.hasAttribute('data-ytoc-thin-progress')
    && !document.documentElement.hasAttribute('data-ytoc-always-show'));
  console.log('Thin progress smoke checks passed');
}

const rollupCaptionWindow = '.caption-window.ytp-caption-window-rollup';
const standardCaptionWindow = '.caption-window:not(.ytp-caption-window-rollup)';

async function assertCaptionStyles(player, label, expected, selector = standardCaptionWindow) {
  const actual = await player.locator(selector).evaluate(windowEl => {
    const segment = windowEl.querySelector('.ytp-caption-segment');
    const container = windowEl.closest('.ytp-caption-window-container');
    const windowRect = windowEl.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    return {
      zoom: getComputedStyle(windowEl).zoom,
      backgroundColor: getComputedStyle(segment).backgroundColor,
      color: getComputedStyle(segment).color,
      centerDelta: Math.abs(
        (windowRect.left + windowRect.width / 2)
        - (containerRect.left + containerRect.width / 2)
      ),
      overflowsContainer: windowRect.left < containerRect.left - 1
        || windowRect.right > containerRect.right + 1,
      clipsLines: windowEl.scrollHeight > windowEl.clientHeight + 1
    };
  });

  for (const [property, value] of Object.entries(expected)) {
    if (property === 'centered') continue;
    if (actual[property] !== value) {
      fail(`expected ${label} ${property} ${value}, got ${actual[property]}`);
    }
  }
  if (expected.centered && actual.centerDelta >= 2) {
    fail(`expected ${label} caption window centered within 2px, got ${actual.centerDelta}px`);
  }
  if (expected.centered && actual.overflowsContainer) {
    fail(`expected ${label} caption window to stay inside the player`);
  }
  if (expected.centered && actual.clipsLines) {
    fail(`expected ${label} caption window to show every caption line`);
  }
}

async function waitForPage(context, expectedUrl) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const page = context.pages().find(candidate => candidate.url() === expectedUrl);
    if (page) return page;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  fail(`expected a new tab at ${expectedUrl}`);
}

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ytoc-smoke-'));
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

  const context = await chromium.launchPersistentContext(profile, options);

  try {
    // The MV3 service worker exposes the extension id.
    let worker = context.serviceWorkers()[0];
    if (!worker) worker = await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).host;
    const welcomeTab = await waitForPage(
      context,
      `chrome-extension://${extensionId}/welcome.html`
    );
    await welcomeTab.waitForLoadState('domcontentloaded');
    await welcomeTab.waitForFunction(
      () => document.querySelector('.subtitle')?.textContent
        === chrome.i18n.getMessage('welcomeSubtitle')
    );
    const localizedTitle = await welcomeTab.evaluate(() => ({
      title: document.title,
      message: chrome.i18n.getMessage('welcomeTitle')
    }));
    if (
      !localizedTitle.title.trim()
      || localizedTitle.title === 'welcomeTitle'
      || localizedTitle.title !== localizedTitle.message
    ) {
      fail(`expected a localized welcome title, got ${JSON.stringify(localizedTitle)}`);
    }
    await welcomeTab.waitForFunction(() => {
      const images = Array.from(document.querySelectorAll('.comparison img'));
      return images.length === 2
        && images.every(image => image.complete && image.naturalWidth > 0 && image.alt.trim());
    }, null, { timeout: 15000 });
    const cycleBinding = await welcomeTab.locator('[data-command="cycle-profile"]').textContent();
    if (cycleBinding?.replace(/\s/g, '') !== cycleShortcutLabel) {
      fail(`expected welcome cycle-profile binding ${cycleShortcutLabel}, got ${cycleBinding}`);
    }
    const demoUrl = await welcomeTab.locator('.primary-link').getAttribute('href');
    if (demoUrl !== 'https://www.youtube.com/watch?v=aqz-KE-bpKQ') {
      fail(`expected the Big Buck Bunny demo link, got ${demoUrl}`);
    }
    await welcomeTab.close();

    const previousSyncSettings = await worker.evaluate(
      () => new Promise(resolve => chrome.storage.sync.get(null, resolve))
    );
    try {
      const savedSettings = await worker.evaluate(() => ({
        settingsSchemaVersion: YtocSettings.RECOMMENDED.settingsSchemaVersion,
        readableCaptions: false
      }));
      await worker.evaluate(settings => new Promise(resolve => {
        chrome.storage.sync.set(settings, resolve);
      }), savedSettings);

      const savedSettingsWelcome = await context.newPage();
      try {
        await savedSettingsWelcome.goto(`chrome-extension://${extensionId}/welcome.html`);
        await savedSettingsWelcome.waitForFunction(
          () => document.querySelector('.subtitle')?.textContent
            === chrome.i18n.getMessage('welcomeSubtitleSaved'),
          null,
          { timeout: 15000 }
        );
        const unchangedSettings = await worker.evaluate(
          () => new Promise(resolve => chrome.storage.sync.get(null, resolve))
        );
        if (
          Object.keys(unchangedSettings).length !== 2
          || unchangedSettings.settingsSchemaVersion !== savedSettings.settingsSchemaVersion
          || unchangedSettings.readableCaptions !== false
        ) {
          fail(`expected the welcome page to leave saved settings unchanged, got ${JSON.stringify(unchangedSettings)}`);
        }
      } finally {
        await savedSettingsWelcome.close();
      }

      const disabledSettings = { ...savedSettings, extensionEnabled: false };
      await worker.evaluate(settings => new Promise(resolve => {
        chrome.storage.sync.set(settings, resolve);
      }), disabledSettings);

      const disabledSettingsWelcome = await context.newPage();
      try {
        await disabledSettingsWelcome.goto(`chrome-extension://${extensionId}/welcome.html`);
        await disabledSettingsWelcome.waitForFunction(
          () => document.querySelector('.subtitle')?.textContent
            === chrome.i18n.getMessage('welcomeSubtitleOff'),
          null,
          { timeout: 15000 }
        );
        const unchangedDisabledSettings = await worker.evaluate(
          () => new Promise(resolve => chrome.storage.sync.get(null, resolve))
        );
        if (
          Object.keys(unchangedDisabledSettings).length !== 3
          || unchangedDisabledSettings.settingsSchemaVersion !== savedSettings.settingsSchemaVersion
          || unchangedDisabledSettings.readableCaptions !== false
          || unchangedDisabledSettings.extensionEnabled !== false
        ) {
          fail(`expected the welcome page to leave disabled saved settings unchanged, got ${JSON.stringify(unchangedDisabledSettings)}`);
        }
      } finally {
        await disabledSettingsWelcome.close();
      }
    } finally {
      await worker.evaluate(snapshot => new Promise(resolve => {
        chrome.storage.sync.clear(() => {
          if (Object.keys(snapshot).length) chrome.storage.sync.set(snapshot, resolve);
          else resolve();
        });
      }), previousSyncSettings);
    }

    const cycleShortcut = await worker.evaluate(() => new Promise(resolve => {
      chrome.commands.getAll(commands => {
        resolve(commands.find(command => command.name === 'cycle-profile')?.shortcut);
      });
    }));
    if (cycleShortcut !== cycleShortcutLabel) {
      fail(`expected cycle-profile shortcut ${cycleShortcutLabel}, got ${cycleShortcut || 'unassigned'}`);
    }
    const hintFormatting = await worker.evaluate(label => ({
      assigned: profileShortcutHint(label),
      unassigned: profileShortcutHint('') === undefined
    }), cycleShortcutLabel);
    if (!hintFormatting.assigned?.includes(cycleShortcutLabel) || !hintFormatting.unassigned) {
      fail(`expected the HUD hint to include an assigned shortcut and omit an unassigned one: ${JSON.stringify(hintFormatting)}`);
    }

    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    await context.route('https://www.youtube.com/**', route => {
      const url = route.request().url();
      if (url.endsWith('/thin-progress.webm')) {
        route.fulfill({ contentType: 'video/webm', body: thinProgressVideo });
        return;
      }
      const body = url.includes('/embed/line')
        ? embedLineFixture
        : url.includes('/embed/')
          ? embedFixture
        : url.includes('/modern')
          ? modernFixture
        : url.includes('/mini')
          ? miniFixture
          : fixture;
      route.fulfill({ contentType: 'text/html', body });
    });
    await page.goto('https://www.youtube.com/watch?v=smoke');
    await page.waitForSelector('html[data-ytoc-enabled]', { timeout: 15000 });
    const playerHintMessages = await worker.evaluate(() => ({
      title: chrome.i18n.getMessage('playerHintTitle'),
      body: chrome.i18n.getMessage('playerHintBody'),
      off: chrome.i18n.getMessage('hudEnhancementsOff'),
      on: chrome.i18n.getMessage('hudEnhancementsOn')
    }));
    await page.waitForFunction(({ title, body }) => {
      const root = document.documentElement;
      const hint = document.querySelector('.ytoc-hud[data-visible]');
      return root.hasAttribute('data-ytoc-enabled')
        && root.hasAttribute('data-ytoc-hint-preview')
        && hint?.textContent.startsWith(title)
        && hint.textContent.includes(body);
    }, playerHintMessages, { timeout: 15000 });
    const playerHintText = await page.locator('.ytoc-hud[data-visible]').innerText();
    if (!playerHintText.startsWith(playerHintMessages.title)
      || !playerHintText.includes(playerHintMessages.body)) {
      fail(`expected the first video to show the localized player hint, got ${JSON.stringify(playerHintText)}`);
    }
    const playerHintPending = await worker.evaluate(() => new Promise(resolve => {
      chrome.storage.local.get('playerHintPending', stored => resolve(stored.playerHintPending));
    }));
    if (playerHintPending !== false) {
      fail(`expected the first video to clear playerHintPending, got ${playerHintPending}`);
    }

    await page.evaluate(() => {
      const scrubber = document.querySelector('#movie_player .ytp-decorated-scrubber-button');
      if (!scrubber) throw new Error('expected the player to have a decorated scrubber');
      scrubber.setAttribute('src', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
    });
    await page.waitForFunction(({ title }) => {
      const root = document.documentElement;
      const hud = document.querySelector('.ytoc-hud[data-visible]');
      return root.hasAttribute('data-ytoc-enabled')
        && root.hasAttribute('data-ytoc-hint-preview')
        && root.hasAttribute('data-ytoc-video-theme')
        && hud?.textContent.startsWith(title);
    }, { title: playerHintMessages.title }, { timeout: 5000 });

    await page.waitForFunction(({ off }) => {
      const root = document.documentElement;
      const hud = document.querySelector('.ytoc-hud[data-visible]');
      return !root.hasAttribute('data-ytoc-enabled')
        && root.hasAttribute('data-ytoc-hint-preview')
        && hud?.textContent.trim() === off;
    }, playerHintMessages, { timeout: 10000 });
    const originalControls = await page.evaluate(() => ({
      enabled: document.documentElement.hasAttribute('data-ytoc-enabled'),
      hintPreview: document.documentElement.hasAttribute('data-ytoc-hint-preview'),
      hud: document.querySelector('.ytoc-hud[data-visible]')?.textContent.trim()
    }));
    if (
      originalControls.enabled
      || !originalControls.hintPreview
      || originalControls.hud !== playerHintMessages.off
    ) {
      fail(`expected the original-controls phase to be active, got ${JSON.stringify(originalControls)}`);
    }

    await page.waitForFunction(({ on }) => {
      const root = document.documentElement;
      const hud = document.querySelector('.ytoc-hud[data-visible]');
      return root.hasAttribute('data-ytoc-enabled')
        && root.hasAttribute('data-ytoc-hint-preview')
        && hud?.textContent.trim() === on;
    }, playerHintMessages, { timeout: 5000 });

    await page.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-enabled')
      && !document.documentElement.hasAttribute('data-ytoc-hint-preview'), null, { timeout: 5000 });

    await page.reload();
    await page.waitForSelector('html[data-ytoc-enabled]', { timeout: 15000 });
    await page.waitForTimeout(1000);
    if (await page.locator('.ytoc-hud[data-visible]').count()) {
      fail('expected the player hint to remain hidden after the first video');
    }

    await worker.evaluate(() => new Promise(resolve => {
      chrome.storage.local.remove('playerHintPending', resolve);
    }));
    await page.reload();
    await page.waitForSelector('html[data-ytoc-enabled]', { timeout: 15000 });
    await page.waitForTimeout(1000);
    if (await page.locator('.ytoc-hud[data-visible]').count()) {
      fail('expected no player hint when playerHintPending is absent');
    }

    await worker.evaluate(() => new Promise(resolve => {
      chrome.storage.local.set({ playerHintPending: true }, resolve);
    }));
    await page.reload();
    await page.waitForSelector('html[data-ytoc-enabled]', { timeout: 15000 });
    await page.waitForFunction(({ title, body }) => {
      const root = document.documentElement;
      const hud = document.querySelector('.ytoc-hud[data-visible]');
      return root.hasAttribute('data-ytoc-hint-preview')
        && hud?.textContent.startsWith(title)
        && hud?.textContent.includes(body);
    }, playerHintMessages, { timeout: 15000 });
    await page.evaluate(title => {
      const root = document.documentElement;
      const hud = document.querySelector('.ytoc-hud[data-visible]');
      if (!root.hasAttribute('data-ytoc-hint-preview') || !hud?.textContent.startsWith(title)) {
        throw new Error('expected phase one before navigating away');
      }
      history.pushState({}, '', '/browse');
    }, playerHintMessages.title);
    await page.waitForFunction(() => {
      const root = document.documentElement;
      return root.hasAttribute('data-ytoc-enabled')
        && !root.hasAttribute('data-ytoc-hint-preview');
    }, null, { timeout: 6000 });
    await worker.evaluate(() => new Promise(resolve => {
      chrome.storage.local.remove('playerHintPending', resolve);
    }));
    await page.goto('https://www.youtube.com/watch?v=smoke');
    await page.waitForSelector('html[data-ytoc-enabled]', { timeout: 15000 });

    await assertThinProgressBehavior(page, worker);

    // The overlay background transitions in over 0.2s; wait for the final alpha.
    await page.waitForFunction(() => {
      const el = document.querySelector('.ytp-chrome-bottom');
      return getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0.9)';
    }, null, { timeout: 15000 });
    const overlay = await page.locator('.ytp-chrome-bottom')
      .evaluate(el => getComputedStyle(el).backgroundColor);
    if (overlay !== 'rgba(0, 0, 0, 0.9)') {
      fail(`expected overlay rgba(0, 0, 0, 0.9), got ${overlay}`);
    }
    const brandingBackground = await page.locator('.branding-img-container')
      .evaluate(el => getComputedStyle(el).backgroundColor);
    if (brandingBackground !== 'rgba(0, 0, 0, 0)') {
      fail(`expected classic branding background transparent, got ${brandingBackground}`);
    }
    await assertCaptionStyles(page, 'classic recommended', {
      zoom: '1.4',
      backgroundColor: 'rgba(0, 0, 0, 0.9)',
      color: 'rgb(255, 255, 255)',
      centered: true
    });
    await assertCaptionStyles(page, 'classic auto-generated', {
      zoom: '1.4',
      backgroundColor: 'rgba(0, 0, 0, 0.9)',
      color: 'rgb(255, 255, 255)',
      centered: true
    }, rollupCaptionWindow);

    const modern = await context.newPage();
    await modern.goto('https://www.youtube.com/modern');
    await modern.waitForFunction(() => {
      const rightControls = document.querySelector('.ytp-right-controls');
      return document.documentElement.hasAttribute('data-ytoc-enabled')
        && rightControls
        && getComputedStyle(rightControls).backgroundColor === 'rgba(0, 0, 0, 0.9)';
    }, null, { timeout: 15000 });
    const modernDefaultStyles = await modern.locator('#movie_player').evaluate(player => {
      const backgroundColor = selector => getComputedStyle(player.querySelector(selector)).backgroundColor;
      return {
        chromeBottom: backgroundColor('.ytp-chrome-bottom'),
        volumeArea: backgroundColor('.ytp-volume-area'),
        timeWrapper: backgroundColor('.ytp-time-wrapper'),
        rightControls: backgroundColor('.ytp-right-controls'),
        playButton: backgroundColor('.ytp-play-button'),
        settingsButton: backgroundColor('.ytp-settings-button'),
        branding: backgroundColor('.branding-img-container'),
        rightControlsRadius: getComputedStyle(player.querySelector('.ytp-right-controls')).borderRadius,
        rightControlsMarginTop: getComputedStyle(player.querySelector('.ytp-right-controls')).marginTop
      };
    });
    const expectedModernDefaultStyles = {
      chromeBottom: 'rgba(0, 0, 0, 0)',
      volumeArea: 'rgba(0, 0, 0, 0.9)',
      timeWrapper: 'rgba(0, 0, 0, 0.9)',
      rightControls: 'rgba(0, 0, 0, 0.9)',
      playButton: 'rgba(0, 0, 0, 0.9)',
      settingsButton: 'rgba(0, 0, 0, 0)',
      branding: 'rgba(0, 0, 0, 0)',
      rightControlsRadius: '28px',
      rightControlsMarginTop: '8px'
    };
    for (const [style, expected] of Object.entries(expectedModernDefaultStyles)) {
      const actual = modernDefaultStyles[style];
      if (actual !== expected) {
        fail(`expected modern ${style} ${expected}, got ${actual}`);
      }
    }
    const mini = await context.newPage();
    await mini.goto('https://www.youtube.com/mini');
    await mini.waitForFunction(() => {
      const list = document.querySelector('.ytp-progress-list');
      return document.documentElement.hasAttribute('data-ytoc-enabled')
        && list
        && getComputedStyle(list).height === '12px';
    }, null, { timeout: 15000 });
    await updateSyncSettings(worker, {
      hideControls: true,
      alwaysShowControls: false,
      thinProgressBar: true,
      thinProgressTime: false
    });
    await mini.waitForFunction(() => {
      const player = document.querySelector('#movie_player');
      const video = player?.querySelector('video');
      const controls = player?.querySelector('.ytp-miniplayer-controls');
      const time = player?.querySelector('.ytp-time-display');
      const closeButton = player?.querySelector('.ytp-miniplayer-close-button');
      const expandButton = player?.querySelector('.ytp-miniplayer-expand-watch-page-button');
      const bar = player?.querySelector('.ytoc-thin-progress');
      return document.documentElement.hasAttribute('data-ytoc-hide-controls')
        && video?.readyState >= 1
        && Number.isFinite(video.duration)
        && getComputedStyle(controls).visibility === 'hidden'
        && getComputedStyle(controls).pointerEvents === 'none'
        && getComputedStyle(time).visibility === 'hidden'
        && getComputedStyle(time).pointerEvents === 'none'
        && getComputedStyle(closeButton).visibility !== 'hidden'
        && getComputedStyle(closeButton).pointerEvents !== 'none'
        && getComputedStyle(expandButton).visibility !== 'hidden'
        && getComputedStyle(expandButton).pointerEvents !== 'none'
        && getComputedStyle(bar).display === 'block';
    }, null, { timeout: 15000 });
    await mini.locator('#movie_player').click({ position: { x: 160, y: 100 } });
    await mini.waitForFunction(() => {
      const video = document.querySelector('#movie_player video');
      return !video.paused && video.currentTime > 0;
    });
    await mini.locator('#movie_player').click({ position: { x: 160, y: 100 } });
    await mini.waitForFunction(() => document.querySelector('#movie_player video').paused);
    await updateSyncSettings(worker, { hideControls: false });
    await mini.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-hide-controls'));
    const miniStyles = await mini.locator('#movie_player').evaluate(player => {
      const playerBox = player.getBoundingClientRect();
      const barBox = player.querySelector('.ytp-progress-bar-container').getBoundingClientRect();
      return {
        closeRadius: getComputedStyle(player.querySelector('.ytp-miniplayer-close-button')).borderRadius,
        playRadius: getComputedStyle(player.querySelector('.ytp-play-button')).borderRadius,
        timeWrapper: getComputedStyle(player.querySelector('.ytp-time-wrapper')).backgroundColor,
        barBottomOffset: Math.round(playerBox.bottom - barBox.bottom),
        barInsidePlayer: barBox.top >= playerBox.top
      };
    });
    const expectedMiniStyles = {
      closeRadius: '50%',
      playRadius: '50%',
      timeWrapper: 'rgba(0, 0, 0, 0)',
      barBottomOffset: 0,
      barInsidePlayer: true
    };
    for (const [style, expected] of Object.entries(expectedMiniStyles)) {
      if (miniStyles[style] !== expected) {
        fail(`expected miniplayer ${style} ${expected}, got ${miniStyles[style]}`);
      }
    }
    await mini.close();

    await assertCaptionStyles(modern, 'modern recommended', {
      zoom: '1.4',
      backgroundColor: 'rgba(0, 0, 0, 0.9)',
      color: 'rgb(255, 255, 255)',
      centered: true
    });

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.setViewportSize({ width: 400, height: 1 });
    await popup.waitForFunction(() => new Promise(resolve => {
      chrome.storage.local.get(['installedAt', 'popupOpens'], stored => {
        resolve(
          Number.isFinite(stored.installedAt)
          && stored.popupOpens === 1
          && document.getElementById('ratePrompt').hidden
        );
      });
    }));
    await popup.waitForFunction(() => {
      const profile = document.querySelector('input[name="accessibilityProfile"][value="high-contrast"]');
      return document.getElementById('extensionEnabled').checked
        && profile?.checked
        && document.getElementById('progressBarSize').checked
        && document.getElementById('thinProgressBar').checked
        && !document.getElementById('thinProgressTime').checked
        && document.getElementById('readableCaptions').checked;
    });
    if (!await popup.locator('#extensionEnabled').isChecked()) {
      fail('expected extension enabled with the recommended settings');
    }
    await assertHeaderLayout(popup, { ratePromptVisible: true });
    await setLocalStorage(popup, {
      whatsNewVersion: extensionVersion,
      whatsNewDismissed: ''
    });
    await popup.reload();
    await popup.waitForFunction(version => !document.getElementById('whatsNew').hidden
      && document.getElementById('whatsNewTitle').textContent === `New in ${version}`
      && document.getElementById('ratePrompt').hidden, featureVersion);
    await assertHeaderLayout(popup, { whatsNewVisible: true });
    if (process.env.YTOC_WHATSNEW_SCREENSHOT_DIR) {
      await captureWhatsNewScreenshots(popup, process.env.YTOC_WHATSNEW_SCREENSHOT_DIR);
    }
    await setLocalStorage(popup, {
      whatsNewVersion: extensionVersion,
      whatsNewDismissed: featureVersion
    });
    await popup.reload();
    await popup.waitForFunction(() => document.getElementById('whatsNew').hidden);
    await popup.waitForFunction(expected => {
      const keys = Array.from(document.querySelectorAll('#shortcutKeys kbd'), key => key.textContent);
      return keys.join('|') === expected;
    }, toggleShortcutKeys.join('|'));
    const shortcutKeys = await popup.locator('#shortcutKeys kbd').allTextContents();
    if (JSON.stringify(shortcutKeys) !== JSON.stringify(toggleShortcutKeys)) {
      fail(`expected shortcut keys ${toggleShortcutKeys.join(', ')}, got ${shortcutKeys.join(', ')}`);
    }
    await popup.evaluate(({ extensionVersion, featureVersion }) => new Promise(resolve => {
      chrome.storage.local.set({ whatsNewVersion: extensionVersion, whatsNewDismissed: featureVersion }, resolve);
    }), { extensionVersion, featureVersion });
    const closedPopupHeight = await popup.evaluate(() => {
      document.querySelector('details.customize').open = false;
      document.getElementById('whatsNew').hidden = true;
      return document.documentElement.scrollHeight;
    });
    if (closedPopupHeight > 600) {
      fail(`expected closed popup height at most 600px, got ${closedPopupHeight}px`);
    }
    await page.waitForFunction(() => {
      const html = document.documentElement;
      return html.getAttribute('data-ytoc-profile') === 'high-contrast'
        && html.getAttribute('data-ytoc-progress') === 'large'
        && html.getAttribute('data-ytoc-captions') === 'white';
    }, null, { timeout: 15000 });
    await modern.waitForFunction(() => {
      const html = document.documentElement;
      return html.getAttribute('data-ytoc-profile') === 'high-contrast'
        && html.getAttribute('data-ytoc-progress') === 'large'
        && html.getAttribute('data-ytoc-captions') === 'white';
    }, null, { timeout: 15000 });
    await popup.emulateMedia({ colorScheme: 'dark' });
    const darkPopupBackground = await popup.locator('body')
      .evaluate(el => getComputedStyle(el).backgroundColor);
    if (darkPopupBackground !== 'rgb(18, 21, 28)') {
      fail(`expected dark popup background rgb(18, 21, 28), got ${darkPopupBackground}`);
    }
    await popup.emulateMedia({ colorScheme: 'light' });
    await popup.setViewportSize({ width: 360, height: 720 });
    await popup.locator('details.customize > summary').click();
    await popup.locator('input[name="highlightColor"][value="yellow"]').check();
    await popup.locator('input[name="captionColor"][value="yellow"]').check();
    await popup.locator('#alwaysShowControls').check();
    await page.waitForFunction(() => {
      const html = document.documentElement;
      return html.getAttribute('data-ytoc-highlight') === 'yellow'
        && html.getAttribute('data-ytoc-captions') === 'yellow'
        && html.hasAttribute('data-ytoc-always-show');
    }, null, { timeout: 15000 });
    await popup.locator('#thinProgressTime').check();
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-thin-progress-time'));
    const timeOnStatus = await popup.evaluate(() => chrome.i18n.getMessage('statusThinProgressTimeOn'));
    await popup.waitForFunction(expected => document.getElementById('status').textContent === expected, timeOnStatus);
    await popup.locator('#thinProgressTime').uncheck();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-thin-progress-time'));
    const timeOffStatus = await popup.evaluate(() => chrome.i18n.getMessage('statusThinProgressTimeOff'));
    await popup.waitForFunction(expected => document.getElementById('status').textContent === expected, timeOffStatus);
    await popup.locator('#thinProgressBar').uncheck();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-thin-progress'));
    if (!await popup.locator('#thinProgressTime').isDisabled()) {
      fail('expected the thin-progress time option to be disabled when its bar is off');
    }
    const thinBarOffStatus = await popup.evaluate(() => chrome.i18n.getMessage('statusThinProgressBarOff'));
    await popup.waitForFunction(expected => document.getElementById('status').textContent === expected, thinBarOffStatus);
    await popup.locator('#thinProgressBar').check();
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-thin-progress'));
    const thinBarOnStatus = await popup.evaluate(() => chrome.i18n.getMessage('statusThinProgressBarOn'));
    await popup.waitForFunction(expected => document.getElementById('status').textContent === expected, thinBarOnStatus);

    await popup.locator('#alwaysShowControls').uncheck();
    await modern.locator('#movie_player').evaluate(player => player.classList.add('ytp-fullscreen'));
    await popup.locator('#hideControls').check();
    await page.locator('#movie_player').evaluate(player => player.classList.remove('ytp-autohide'));
    await page.waitForFunction(() => {
      const html = document.documentElement;
      const chrome = document.querySelector('#movie_player .ytp-chrome-bottom');
      const branding = document.querySelector('#movie_player .branding-img-container');
      const bar = document.querySelector('#movie_player .ytoc-thin-progress');
      return html.hasAttribute('data-ytoc-hide-controls')
        && !html.hasAttribute('data-ytoc-always-show')
        && getComputedStyle(chrome).visibility === 'hidden'
        && getComputedStyle(chrome).pointerEvents === 'none'
        && getComputedStyle(branding).visibility === 'hidden'
        && getComputedStyle(branding).pointerEvents === 'none'
        && getComputedStyle(bar).display === 'block';
    });
    await modern.waitForFunction(() => {
      const player = document.querySelector('#movie_player');
      const hidden = selector => {
        const element = player.querySelector(selector);
        const style = getComputedStyle(element);
        return style.opacity === '0'
          && style.visibility === 'hidden'
          && style.pointerEvents === 'none';
      };
      return document.documentElement.hasAttribute('data-ytoc-hide-controls')
        && player.classList.contains('ytp-fullscreen')
        && hidden('.branding-img-container')
        && hidden('.ytp-fullscreen-metadata')
        && hidden('yt-player-overlay-video-details-renderer')
        && hidden('.ytp-fullscreen-quick-actions')
        && hidden('yt-player-quick-action-buttons')
        && hidden('.ytp-fullscreen-grid-expand-button');
    }, null, { timeout: 15000 });
    const hideOnStatus = await popup.evaluate(() => chrome.i18n.getMessage('statusHideControlsOn'));
    await popup.waitForFunction(expected => document.getElementById('status').textContent === expected, hideOnStatus);
    await popup.locator('#alwaysShowControls').check();
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-always-show')
      && !document.documentElement.hasAttribute('data-ytoc-hide-controls'));
    await popup.locator('#hideControls').check();
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-hide-controls')
      && !document.documentElement.hasAttribute('data-ytoc-always-show'));
    await popup.locator('#hideControls').uncheck();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-hide-controls'));
    const hideOffStatus = await popup.evaluate(() => chrome.i18n.getMessage('statusHideControlsOff'));
    await popup.waitForFunction(expected => document.getElementById('status').textContent === expected, hideOffStatus);

    await modern.locator('#movie_player').evaluate(player => player.classList.add('ytp-autohide'));
    await modern.waitForFunction(() => {
      const player = document.querySelector('#movie_player');
      return getComputedStyle(player.querySelector('.ytp-fullscreen-metadata')).opacity === '0'
        && getComputedStyle(player.querySelector('.ytp-fullscreen-quick-actions')).opacity === '0'
        && getComputedStyle(player.querySelector('.ytp-fullscreen-grid')).opacity === '0'
        && getComputedStyle(player.querySelector('.ytp-fullscreen-grid')).display === 'none';
    }, null, { timeout: 15000 });
    await popup.locator('#alwaysShowControls').check();
    await modern.waitForFunction(() => {
      const html = document.documentElement;
      const player = document.querySelector('#movie_player');
      const visible = selector => {
        const style = getComputedStyle(player.querySelector(selector));
        return Number.parseFloat(style.opacity) > 0
          && style.visibility !== 'hidden'
          && style.display !== 'none';
      };
      return html.hasAttribute('data-ytoc-always-show')
        && !html.hasAttribute('data-ytoc-hide-controls')
        && player.classList.contains('ytp-autohide')
        && visible('.ytp-fullscreen-metadata')
        && visible('.ytp-fullscreen-quick-actions')
        && visible('.ytp-fullscreen-grid')
        && getComputedStyle(player.querySelector('.ytp-fullscreen-grid')).display === 'block'
        && visible('.ytp-fullscreen-grid-expand-button');
    }, null, { timeout: 15000 });
    await popup.locator('#alwaysShowControls').uncheck();
    await modern.locator('#movie_player').evaluate(player => player.classList.remove('ytp-fullscreen', 'ytp-autohide'));
    await page.locator('#movie_player').evaluate(player => player.classList.add('ytp-autohide'));
    await popup.locator('#alwaysShowControls').check();
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-always-show')
      && !document.documentElement.hasAttribute('data-ytoc-hide-controls'));

    await popup.locator('#restoreYouTube').click();
    await page.waitForFunction(() => {
      const html = document.documentElement;
      return !html.hasAttribute('data-ytoc-enabled')
        && !html.hasAttribute('data-ytoc-thin-progress')
        && !html.hasAttribute('data-ytoc-thin-progress-time');
    });
    await modern.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-enabled'));
    await popup.waitForTimeout(300);
    const restoredSettings = await popup.evaluate(() => new Promise(resolve => {
      chrome.storage.sync.get(null, resolve);
    }));
    if (restoredSettings.extensionEnabled !== false
      || restoredSettings.accessibilityProfile !== 'high-contrast'
      || restoredSettings.overlayOpacity !== 0.9
      || restoredSettings.progressBarSize !== 'large'
      || restoredSettings.readableCaptions !== true
      || restoredSettings.captionColor !== 'yellow'
      || restoredSettings.highlightColor !== 'yellow'
      || restoredSettings.alwaysShowControls !== true
      || restoredSettings.thinProgressBar !== true
      || restoredSettings.thinProgressTime !== false) {
      fail(`Restore YouTube changed saved choices: ${JSON.stringify(restoredSettings)}`);
    }
    const restoreState = await popup.evaluate(() => ({
      enabled: document.getElementById('extensionEnabled').checked,
      restoreDisabled: document.getElementById('restoreYouTube').disabled,
      panelInert: document.getElementById('settingsPanel').inert
    }));
    if (restoreState.enabled || !restoreState.restoreDisabled || !restoreState.panelInert) {
      fail(`expected restored UI disabled with panel inert, got ${JSON.stringify(restoreState)}`);
    }

    await popup.locator('#extensionEnabled').check();
    await page.waitForFunction(() => {
      const html = document.documentElement;
      return html.getAttribute('data-ytoc-highlight') === 'yellow'
        && html.getAttribute('data-ytoc-captions') === 'yellow'
        && html.hasAttribute('data-ytoc-always-show');
    }, null, { timeout: 15000 });
    await modern.waitForFunction(() => {
      const html = document.documentElement;
      return html.getAttribute('data-ytoc-highlight') === 'yellow'
        && html.getAttribute('data-ytoc-captions') === 'yellow'
        && html.hasAttribute('data-ytoc-always-show');
    }, null, { timeout: 15000 });
    await popup.waitForTimeout(300);
    if (!await popup.locator('#extensionEnabled').isChecked()) {
      fail('expected extension toggle on after re-enabling enhancements');
    }
    if (await popup.locator('#restoreYouTube').isDisabled()) {
      fail('expected Restore YouTube button enabled after turning enhancements back on');
    }

    await popup.locator('#restoreYouTube').click();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-enabled'));
    await modern.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-enabled'));
    const inertResetState = await popup.evaluate(() => ({
      enabled: document.getElementById('extensionEnabled').checked,
      restoreDisabled: document.getElementById('restoreYouTube').disabled,
      panelInert: document.getElementById('settingsPanel').inert
    }));
    if (inertResetState.enabled || !inertResetState.restoreDisabled || !inertResetState.panelInert) {
      fail(`expected recommended button available with settings inert, got ${JSON.stringify(inertResetState)}`);
    }

    await popup.locator('#resetSettings').click();
    await page.waitForFunction(() => {
      const html = document.documentElement;
      return html.getAttribute('data-ytoc-profile') === 'high-contrast'
        && html.getAttribute('data-ytoc-progress') === 'large'
        && html.getAttribute('data-ytoc-captions') === 'white'
        && html.hasAttribute('data-ytoc-thin-progress')
        && !html.hasAttribute('data-ytoc-thin-progress-time')
        && !html.hasAttribute('data-ytoc-highlight')
        && !html.hasAttribute('data-ytoc-always-show');
    }, null, { timeout: 15000 });
    const recommendedState = await popup.evaluate(() => ({
      enabled: document.getElementById('extensionEnabled').checked,
      profile: document.querySelector('input[name="accessibilityProfile"][value="high-contrast"]').checked,
      progress: document.getElementById('progressBarSize').checked,
      thinProgress: document.getElementById('thinProgressBar').checked,
      thinProgressTime: document.getElementById('thinProgressTime').checked,
      captions: document.getElementById('readableCaptions').checked,
      opacity: document.getElementById('overlayOpacity').value,
      restoreDisabled: document.getElementById('restoreYouTube').disabled
    }));
    if (!recommendedState.enabled || !recommendedState.profile || !recommendedState.progress
      || !recommendedState.thinProgress || recommendedState.thinProgressTime
      || !recommendedState.captions || recommendedState.opacity !== '90' || recommendedState.restoreDisabled) {
      fail(`expected recommended popup defaults, got ${JSON.stringify(recommendedState)}`);
    }

    await popup.locator('#readableCaptions').check();
    const readableCaptionsStored = await popup.evaluate(() => new Promise(resolve => {
      chrome.storage.sync.get('readableCaptions', result => resolve(result.readableCaptions));
    }));
    if (readableCaptionsStored !== true) {
      fail(`expected readableCaptions stored as true, got ${readableCaptionsStored}`);
    }
    await page.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-captions') === 'white');
    await modern.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-captions') === 'white');
    await assertCaptionStyles(page, 'classic readable', {
      zoom: '1.4',
      backgroundColor: 'rgba(0, 0, 0, 0.9)',
      color: 'rgb(255, 255, 255)',
      centered: true
    });
    await assertCaptionStyles(modern, 'modern readable', {
      zoom: '1.4',
      backgroundColor: 'rgba(0, 0, 0, 0.9)',
      color: 'rgb(255, 255, 255)',
      centered: true
    });
    await popup.locator('input[name="captionColor"][value="yellow"]').check();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-captions') === 'yellow');
    await modern.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-captions') === 'yellow');
    await assertCaptionStyles(page, 'classic yellow', {
      zoom: '1.4',
      backgroundColor: 'rgba(0, 0, 0, 0.9)',
      color: 'rgb(255, 212, 0)',
      centered: true
    });
    await assertCaptionStyles(page, 'classic auto-generated yellow', {
      zoom: '1.4',
      backgroundColor: 'rgba(0, 0, 0, 0.9)',
      color: 'rgb(255, 212, 0)',
      centered: true
    }, rollupCaptionWindow);
    await assertCaptionStyles(modern, 'modern yellow', {
      zoom: '1.4',
      backgroundColor: 'rgba(0, 0, 0, 0.9)',
      color: 'rgb(255, 212, 0)',
      centered: true
    });
    await popup.locator('input[name="accessibilityProfile"][value="high-contrast"]').check();
    await popup.locator('#progressBarSize').check();
    await popup.locator('input[name="highlightColor"][value="yellow"]').check();

    await page.waitForFunction(() => {
      const html = document.documentElement;
      return html.getAttribute('data-ytoc-profile') === 'high-contrast'
        && html.getAttribute('data-ytoc-progress') === 'large'
        && html.getAttribute('data-ytoc-highlight') === 'yellow';
    }, null, { timeout: 15000 });

    const progressHeight = await page.locator('.ytp-progress-list')
      .evaluate(el => getComputedStyle(el).height);
    if (progressHeight !== '12px') {
      fail(`expected progress-list height 12px, got ${progressHeight}`);
    }

    const progressColor = await page.locator('.ytp-play-progress')
      .evaluate(el => getComputedStyle(el).backgroundColor);
    if (progressColor !== 'rgb(255, 212, 0)') {
      fail(`expected play-progress rgb(255, 212, 0), got ${progressColor}`);
    }
    const classicTimeColor = await page.locator('.ytp-time-current')
      .evaluate(el => getComputedStyle(el).color);
    if (classicTimeColor !== 'rgb(255, 212, 0)') {
      fail(`expected classic time color rgb(255, 212, 0), got ${classicTimeColor}`);
    }
    const modernTimeColor = await modern.locator('.ytp-time-current')
      .evaluate(el => getComputedStyle(el).color);
    if (modernTimeColor !== 'rgb(255, 212, 0)') {
      fail(`expected modern time color rgb(255, 212, 0), got ${modernTimeColor}`);
    }

    // --- Player themes: custom color, gradient, scrubber icon, video theme ---
    await popup.locator('input[name="highlightColor"][value="custom"]').check();
    await popup.locator('#highlightCustomColor').fill('#00ff88');
    await page.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-highlight') === 'custom'
      && getComputedStyle(document.documentElement).getPropertyValue('--ytoc-highlight').trim() === '#00ff88');
    const customProgressColor = await page.locator('.ytp-play-progress')
      .evaluate(el => getComputedStyle(el).backgroundColor);
    if (customProgressColor !== 'rgb(0, 255, 136)') {
      fail(`expected play-progress rgb(0, 255, 136), got ${customProgressColor}`);
    }

    await popup.locator('#highlightGradient').check();
    await popup.locator('#highlightGradientColor').fill('#0000ff');
    await page.waitForFunction(() => getComputedStyle(document.documentElement)
      .getPropertyValue('--ytoc-highlight-end').trim() === '#0000ff');
    const gradientImage = await page.locator('.ytp-play-progress')
      .evaluate(el => getComputedStyle(el).backgroundImage);
    if (!gradientImage.includes('linear-gradient') || !gradientImage.includes('rgb(0, 0, 255)')) {
      fail(`expected linear-gradient ending in rgb(0, 0, 255), got ${gradientImage}`);
    }
    const gradientHandleColor = await page.locator('.ytp-scrubber-button')
      .evaluate(el => getComputedStyle(el).backgroundColor);
    if (gradientHandleColor !== 'rgb(0, 0, 255)') {
      fail(`expected scrubber to take the gradient end color rgb(0, 0, 255), got ${gradientHandleColor}`);
    }

    await popup.locator('input[name="scrubberIcon"][value="star"]').check();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-scrubber') === 'star');
    const scrubberStyle = await page.locator('.ytp-scrubber-button').evaluate(el => {
      const style = getComputedStyle(el);
      return { maskImage: style.maskImage || style.webkitMaskImage, borderRadius: style.borderRadius };
    });
    if (!scrubberStyle.maskImage.startsWith('url(') || scrubberStyle.borderRadius !== '0px') {
      fail(`expected scrubber mask url and 0px radius, got ${JSON.stringify(scrubberStyle)}`);
    }
    const iconHandleColor = await page.locator('.ytp-scrubber-button')
      .evaluate(el => getComputedStyle(el).backgroundColor);
    if (iconHandleColor !== 'rgb(0, 0, 255)') {
      fail(`expected icon handle to take the gradient end color rgb(0, 0, 255), got ${iconHandleColor}`);
    }

    // A video theme (decorated scrubber with src) wins while respectVideoTheme is on.
    await page.evaluate(() => {
      document.querySelector('#movie_player .ytp-decorated-scrubber-button')
        .setAttribute('src', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
    });
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-ytoc-video-theme')
      && !document.documentElement.hasAttribute('data-ytoc-highlight')
      && !document.documentElement.hasAttribute('data-ytoc-scrubber'));
    const storedHighlight = await popup.evaluate(() => new Promise(resolve => {
      chrome.storage.sync.get('highlightColor', stored => resolve(stored.highlightColor));
    }));
    if (storedHighlight !== 'custom') {
      fail(`expected stored highlightColor custom, got ${storedHighlight}`);
    }
    await popup.locator('#respectVideoTheme').uncheck();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-highlight') === 'custom'
      && document.documentElement.getAttribute('data-ytoc-scrubber') === 'star');
    await popup.locator('#respectVideoTheme').check();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-highlight'));
    await page.evaluate(() => {
      document.querySelector('#movie_player .ytp-decorated-scrubber-button').removeAttribute('src');
    });
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-video-theme')
      && document.documentElement.getAttribute('data-ytoc-highlight') === 'custom'
      && document.documentElement.getAttribute('data-ytoc-scrubber') === 'star');

    // Restore the yellow highlight / default handle the later steps expect.
    await popup.locator('#highlightGradient').uncheck();
    await popup.locator('input[name="scrubberIcon"][value="default"]').check();
    await popup.locator('input[name="highlightColor"][value="yellow"]').check();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-highlight') === 'yellow'
      && !document.documentElement.hasAttribute('data-ytoc-scrubber'));

    // --- Embed scenario: same settings applied to the newer embed control DOM ---
    const embed = await context.newPage();
    await embed.goto('https://www.youtube.com/embed/test');
    await embed.waitForFunction(() => {
      const html = document.documentElement;
      return html.getAttribute('data-ytoc-profile') === 'high-contrast'
        && html.getAttribute('data-ytoc-progress') === 'large'
        && html.getAttribute('data-ytoc-highlight') === 'yellow';
    }, null, { timeout: 15000 });

    await updateSyncSettings(worker, {
      hideControls: true,
      alwaysShowControls: false,
      thinProgressBar: true,
      thinProgressTime: false
    });
    await embed.waitForFunction(() => {
      const player = document.querySelector('#movie_player');
      const video = player?.querySelector('video');
      const host = document.querySelector('ytm-watch-player-controls');
      const overlay = document.querySelector('#player-control-overlay');
      const controls = document.querySelector('#player-controls');
      const cue = document.querySelector('.ytmCuedOverlayPlayButton');
      const bar = player?.querySelector('.ytoc-thin-progress');
      const hidden = element => {
        const style = getComputedStyle(element);
        return style.opacity === '0'
          && style.visibility === 'hidden'
          && style.pointerEvents === 'none';
      };
      const visible = element => {
        return getComputedStyle(element).visibility === 'visible';
      };
      return document.documentElement.hasAttribute('data-ytoc-hide-controls')
        && host?.contains(overlay)
        && controls?.contains(host)
        && !player.contains(overlay)
        && controls?.parentElement === document.body
        && !player.contains(controls)
        && video?.readyState >= 1
        && Number.isFinite(video.duration)
        && hidden(overlay)
        && visible(host)
        && getComputedStyle(host).pointerEvents === 'none'
        && visible(controls)
        && getComputedStyle(controls).pointerEvents === 'none'
        && cue?.parentElement?.tagName.toLowerCase() === 'cued-overlay'
        && !cue.closest('#player-control-overlay')
        && cue.closest('ytm-watch-player-controls')
        && visible(cue)
        && getComputedStyle(cue).pointerEvents === 'auto'
        && getComputedStyle(bar).display === 'block';
    }, null, { timeout: 15000 });
    await embed.locator('.ytmCuedOverlayPlayButton').click();
    await embed.waitForFunction(() => {
      const video = document.querySelector('#movie_player video');
      return !video.paused && video.currentTime > 0
        && document.querySelector('cued-overlay').hidden;
    });
    await embed.locator('#movie_player').click({ position: { x: 40, y: 100 } });
    await embed.waitForFunction(() => {
      const video = document.querySelector('#movie_player video');
      return video.paused;
    });
    await embed.locator('#movie_player').click({ position: { x: 40, y: 100 } });
    await embed.waitForFunction(() => {
      const video = document.querySelector('#movie_player video');
      return !video.paused && video.currentTime > 0;
    });
    await updateSyncSettings(worker, { hideControls: false });
    await embed.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-hide-controls'));

    const fillStyle = await embed.locator('.ytChapteredProgressBarChapteredPlayerBarFill')
      .evaluate(el => {
        const style = getComputedStyle(el);
        return { height: style.height, backgroundColor: style.backgroundColor, backgroundImage: style.backgroundImage };
      });
    if (fillStyle.height !== '12px') {
      fail(`expected embed fill height 12px, got ${fillStyle.height}`);
    }
    if (fillStyle.backgroundColor !== 'rgb(255, 212, 0)') {
      fail(`expected embed fill background-color rgb(255, 212, 0), got ${fillStyle.backgroundColor}`);
    }
    if (!fillStyle.backgroundImage.includes('linear-gradient')) {
      fail(`expected embed fill background-image linear-gradient, got ${fillStyle.backgroundImage}`);
    }

    const chapterSeenColor = await embed.locator('.ytChapteredProgressBarChapteredPlayerBarChapterSeen')
      .evaluate(el => getComputedStyle(el).backgroundColor);
    if (chapterSeenColor !== 'rgb(255, 212, 0)') {
      fail(`expected embed chapter background-color rgb(255, 212, 0), got ${chapterSeenColor}`);
    }

    const dotTransform = await embed.locator('.ytProgressBarPlayheadProgressBarPlayheadDot')
      .evaluate(el => getComputedStyle(el).transform);
    if (dotTransform !== 'matrix(1.8, 0, 0, 1.8, 0, 0)') {
      fail(`expected embed playhead transform matrix(1.8, 0, 0, 1.8, 0, 0), got ${dotTransform}`);
    }

    const embedButtonStyles = await embed.locator('#player-controls').evaluate(controls => {
      const style = selector => getComputedStyle(controls.querySelector(selector));
      return {
        muteRadius: style('.ytmMuteButtonButton').borderRadius,
        fullscreenButton: style('button.fullscreen-icon').backgroundColor,
        fullscreenArea: style('.player-bottom-controls-fullscreen-icon-visible-area').backgroundColor,
        muteMatchesFullscreenArea: style('.ytmMuteButtonButton').backgroundColor
          === style('.player-bottom-controls-fullscreen-icon-visible-area').backgroundColor
      };
    });
    const expectedEmbedButtonStyles = {
      muteRadius: '50%',
      fullscreenButton: 'rgba(0, 0, 0, 0)',
      muteMatchesFullscreenArea: true
    };
    for (const [style, expected] of Object.entries(expectedEmbedButtonStyles)) {
      if (embedButtonStyles[style] !== expected) {
        fail(`expected embed ${style} ${expected}, got ${embedButtonStyles[style]} (${JSON.stringify(embedButtonStyles)})`);
      }
    }
    if (embedButtonStyles.fullscreenArea === 'rgba(0, 0, 0, 0.3)') {
      fail('expected the embed fullscreen button area to get the extension background');
    }

    const iconFill = await embed.locator('button.player-control-play-pause-icon svg path')
      .evaluate(el => getComputedStyle(el).fill);
    if (iconFill !== 'rgb(255, 212, 0)') {
      fail(`expected embed icon fill rgb(255, 212, 0), got ${iconFill}`);
    }

    const lineEmbed = await context.newPage();
    await lineEmbed.goto('https://www.youtube.com/embed/line');
    await lineEmbed.waitForFunction(() => {
      const html = document.documentElement;
      return html.getAttribute('data-ytoc-profile') === 'high-contrast'
        && html.getAttribute('data-ytoc-progress') === 'large'
        && html.getAttribute('data-ytoc-highlight') === 'yellow';
    }, null, { timeout: 15000 });

    const playedLineStyle = await lineEmbed.locator('.ytProgressBarLineProgressBarPlayed')
      .evaluate(el => {
        const style = getComputedStyle(el);
        return { height: style.height, backgroundColor: style.backgroundColor, backgroundImage: style.backgroundImage };
      });
    if (playedLineStyle.height !== '12px') {
      fail(`expected embed line height 12px, got ${playedLineStyle.height}`);
    }
    if (playedLineStyle.backgroundColor !== 'rgb(255, 212, 0)') {
      fail(`expected embed line background-color rgb(255, 212, 0), got ${playedLineStyle.backgroundColor}`);
    }
    if (!playedLineStyle.backgroundImage.includes('linear-gradient')) {
      fail(`expected embed line background-image linear-gradient, got ${playedLineStyle.backgroundImage}`);
    }

    // --- Reset: highlight and progress back to default restores embed styling ---
    await popup.locator('input[name="highlightColor"][value="default"]').check();
    await popup.locator('#progressBarSize').uncheck();
    await popup.locator('#readableCaptions').uncheck();

    await embed.waitForFunction(() => {
      const html = document.documentElement;
      return !html.hasAttribute('data-ytoc-highlight') && !html.hasAttribute('data-ytoc-progress');
    }, null, { timeout: 15000 });
    await lineEmbed.waitForFunction(() => {
      const html = document.documentElement;
      return !html.hasAttribute('data-ytoc-highlight') && !html.hasAttribute('data-ytoc-progress');
    }, null, { timeout: 15000 });
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-captions'));
    await modern.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-captions'));
    await assertCaptionStyles(page, 'classic reset', {
      zoom: '1',
      backgroundColor: 'rgba(8, 8, 8, 0.75)',
      color: 'rgb(255, 255, 255)'
    });
    await assertCaptionStyles(page, 'classic auto-generated reset', {
      zoom: '1',
      backgroundColor: 'rgba(8, 8, 8, 0.75)',
      color: 'rgb(255, 255, 255)'
    }, rollupCaptionWindow);
    await assertCaptionStyles(modern, 'modern reset', {
      zoom: '1',
      backgroundColor: 'rgba(8, 8, 8, 0.75)',
      color: 'rgb(255, 255, 255)'
    });

    const resetFill = await embed.locator('.ytChapteredProgressBarChapteredPlayerBarFill')
      .evaluate(el => {
        const style = getComputedStyle(el);
        return { height: style.height, backgroundImage: style.backgroundImage };
      });
    if (resetFill.height !== '3px') {
      fail(`expected embed fill height back to 3px, got ${resetFill.height}`);
    }
    if (resetFill.backgroundImage === 'none') {
      fail('expected embed fill background-image restored to a gradient, got none');
    }
    const resetPlayedLineStyle = await lineEmbed.locator('.ytProgressBarLineProgressBarPlayed')
      .evaluate(el => {
        const style = getComputedStyle(el);
        return { height: style.height, backgroundImage: style.backgroundImage };
      });
    if (resetPlayedLineStyle.height !== '3px') {
      fail(`expected embed line height back to 3px, got ${resetPlayedLineStyle.height}`);
    }
    if (!resetPlayedLineStyle.backgroundImage.includes('linear-gradient')) {
      fail(`expected embed line background-image restored to a gradient, got ${resetPlayedLineStyle.backgroundImage}`);
    }

    await popup.locator('#readableCaptions').check();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-captions') === 'yellow');
    await modern.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-captions') === 'yellow');
    await popup.locator('#extensionEnabled').uncheck();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-enabled')
      && !document.documentElement.hasAttribute('data-ytoc-captions'));
    await modern.waitForFunction(() => !document.documentElement.hasAttribute('data-ytoc-enabled')
      && !document.documentElement.hasAttribute('data-ytoc-captions'));

    await popup.evaluate(() => new Promise(resolve => {
      chrome.storage.sync.set({
        extensionEnabled: true,
        accessibilityProfile: 'low-vision',
        overlayOpacity: 0.95
      }, resolve);
    }));
    await page.reload();
    await page.waitForFunction(() => document.documentElement.getAttribute('data-ytoc-profile') === 'high-contrast');
    await popup.reload();
    await popup.waitForFunction(() => {
      const profile = document.querySelector('input[name="accessibilityProfile"][value="high-contrast"]');
      return profile?.checked && document.getElementById('overlayOpacity').value === '95';
    });

    const installedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
    const eligibleRatePromptState = {
      installedAt,
      popupOpens: 5,
      ratePromptDone: false,
      ratePromptShown: 0,
      whatsNewVersion: extensionVersion,
      whatsNewDismissed: featureVersion
    };

    await setLocalStorage(popup, eligibleRatePromptState);
    await popup.reload();
    await waitForRatePromptState(popup, { visible: true, shown: 1, popupOpens: 6 });
    if (process.env.YTOC_SCREENSHOT_DIR) {
      await captureRatePromptScreenshots(popup, process.env.YTOC_SCREENSHOT_DIR);
    }
    await popup.locator('#ratePromptDismiss').click();
    await waitForRatePromptState(popup, { visible: false, shown: 1, popupOpens: 6 });
    const dismissedState = await popup.evaluate(() => new Promise(resolve => {
      chrome.storage.local.get('ratePromptDone', stored => resolve(stored.ratePromptDone));
    }));
    if (!dismissedState) {
      fail('expected No thanks to persist ratePromptDone');
    }
    await popup.reload();
    await waitForRatePromptState(popup, { visible: false, shown: 1, popupOpens: 7 });

    await setLocalStorage(popup, eligibleRatePromptState);
    await popup.reload();
    await waitForRatePromptState(popup, { visible: true, shown: 1, popupOpens: 6 });
    const tabsCreateInstrumented = await popup.evaluate(() => {
      const originalCreate = chrome.tabs.create;
      const wrappedCreate = function (...args) {
        window.__ratePromptRequestedUrl = args[0]?.url;
        return originalCreate.apply(chrome.tabs, args);
      };
      chrome.tabs.create = wrappedCreate;
      return chrome.tabs.create === wrappedCreate;
    });
    if (!tabsCreateInstrumented) fail('could not instrument chrome.tabs.create for the rate-prompt smoke test');
    const ratingTabPromise = context.waitForEvent('page');
    await popup.locator('#ratePromptRate').click();
    const ratingTab = await ratingTabPromise;
    const ratingUrl = await popup.evaluate(() => window.__ratePromptRequestedUrl);
    if (!ratingUrl?.startsWith(ratePromptReviewsUrl)) {
      fail(`expected the Chrome Web Store reviews URL to open in a new tab, got ${ratingUrl}`);
    }
    const rateClickedDone = await popup.evaluate(() => new Promise(resolve => {
      chrome.storage.local.get('ratePromptDone', stored => resolve(stored.ratePromptDone));
    }));
    if (!rateClickedDone || await popup.locator('#ratePrompt').isVisible()) {
      fail('expected Rate it to hide the banner and persist ratePromptDone');
    }
    await ratingTab.close();

    await setLocalStorage(popup, {
      ...eligibleRatePromptState,
      whatsNewDismissed: ''
    });
    await popup.reload();
    await waitForRatePromptState(popup, { visible: false, shown: 0, popupOpens: 6 });
    if (await popup.locator('#whatsNew').isHidden()) {
      fail('expected the active What’s new banner to take priority over the rating prompt');
    }

    await setLocalStorage(popup, eligibleRatePromptState);
    for (let shown = 1; shown <= 3; shown += 1) {
      await popup.reload();
      await waitForRatePromptState(popup, {
        visible: true,
        shown,
        popupOpens: 5 + shown
      });
    }
    await popup.reload();
    await waitForRatePromptState(popup, { visible: false, shown: 3, popupOpens: 9 });

    console.log('SMOKE PASSED');
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

main().catch(error => fail(error.stack || String(error)));
