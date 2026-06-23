const puppeteer = require('puppeteer');
const path = require('path');
const express = require('express');

let browser = null;
let app = null;
let server = null;
let PORT = 34567;

async function startCheckerEnv() {
  app = express();
  app.use(express.static(path.join(__dirname, '..')));
  
  await new Promise((resolve) => {
    server = app.listen(PORT, '127.0.0.1', () => {
      resolve();
    });
  });

  browser = await puppeteer.launch({
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-web-security',
      '--autoplay-policy=no-user-gesture-required'
    ]
  });
}

async function stopCheckerEnv() {
  if (browser) await browser.close();
  if (server) server.close();
}

/**
 * Checks a single stream using Puppeteer.
 * @param {Object} stream { url, type, kid, keyVal, referer, userAgent }
 */
async function checkStream(stream) {
  if (!browser) throw new Error("Checker environment not started");

  const page = await browser.newPage();
  
  // Apply headers if provided
  if (stream.userAgent) {
    await page.setUserAgent(stream.userAgent);
  }
  if (stream.referer) {
    await page.setExtraHTTPHeaders({
      'Referer': stream.referer
    });
  }

  return new Promise(async (resolve) => {
    let resolved = false;

    // Safety timeout in Node.js side as well
    const timeoutId = setTimeout(async () => {
      if (!resolved) {
        resolved = true;
        await page.close().catch(() => {});
        resolve({
          url: stream.url,
          status: 'error',
          details: 'Checker Timeout (15s)'
        });
      }
    }, 16000);

    // Listen for console messages from the player.html
    page.on('console', async (msg) => {
      const text = msg.text();
      try {
        if (text.startsWith('{')) {
          const data = JSON.parse(text);
          if (data.__checkerResult && !resolved) {
            resolved = true;
            clearTimeout(timeoutId);
            await page.close().catch(() => {});
            resolve({
              url: stream.url,
              status: data.status,
              details: data.details
            });
          }
        }
      } catch (e) {
        // Not a JSON message, ignore
      }
    });

    try {
      await page.goto(`http://127.0.0.1:${PORT}/player.html`);
      
      // Determine type safely
      let type = stream.type || stream.streamType;
      if (!type) {
        type = stream.url.includes('.m3u8') ? 'hls' : stream.url.includes('.mpd') ? 'dash' : 'unknown';
      }

      await page.evaluate((url, type, kid, key) => {
        window.checkStream(url, type, kid, key);
      }, stream.url || stream, type, stream.kid, stream.keyVal);

    } catch (err) {
      if (!resolved) {
        resolved = true;
        clearTimeout(timeoutId);
        await page.close().catch(() => {});
        resolve({
          url: stream.url,
          status: 'error',
          details: err.message
        });
      }
    }
  });
}

module.exports = { startCheckerEnv, stopCheckerEnv, checkStream };
