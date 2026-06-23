#!/usr/bin/env node

const fs = require('fs');
const chalk = require('chalk');
const { startCheckerEnv, stopCheckerEnv, checkStream } = require('./lib/browser-checker');

const args = process.argv.slice(2);
let inputFile = args[0];

// Handle Ctrl+C gracefully
process.on('SIGINT', async () => {
  console.log(chalk.red('\n  ⚠ Process interrupted. Shutting down browser...'));
  await stopCheckerEnv();
  process.exit(0);
});

function printBanner() {
  console.log('');
  console.log(chalk.bold.green('  ╔══════════════════════════════════════════════╗'));
  console.log(chalk.bold.green('  ║') + chalk.bold.white('   ✅ STREAM CHECKER v1.0                     ') + chalk.bold.green('║'));
  console.log(chalk.bold.green('  ║') + chalk.gray('   Verify .m3u8 & .mpd (with DRM) robustness  ') + chalk.bold.green('║'));
  console.log(chalk.bold.green('  ╚══════════════════════════════════════════════╝'));
  console.log('');
}

async function main() {
  printBanner();

  if (!inputFile) {
    const inquirer = require('inquirer');
    const answers = await inquirer.prompt([
      {
        type: 'input',
        name: 'target',
        message: '📂 Enter the path to your JSON file or a single stream URL:',
        validate: input => input.trim() !== '' ? true : 'Please enter a valid path or URL',
      }
    ]);
    inputFile = answers.target.trim();
    console.log('');
  }

  let streamsToCheck = [];

  if (inputFile.startsWith('http')) {
    // Single stream URL
    streamsToCheck.push({ url: inputFile });
  } else {
    // Assume JSON file
    try {
      const content = fs.readFileSync(inputFile, 'utf8');
      const data = JSON.parse(content);
      
      // Parse our extractor output format
      if (data.channels) {
        streamsToCheck.push(...data.channels);
      }
      if (data.rawStreams) {
        data.rawStreams.forEach(url => streamsToCheck.push({ url }));
      }
      // If it's just a raw array
      if (Array.isArray(data)) {
        data.forEach(item => {
          if (typeof item === 'string') streamsToCheck.push({ url: item });
          else streamsToCheck.push(item);
        });
      }
    } catch (err) {
      console.error(chalk.red(`  ✗ Failed to read or parse file: ${err.message}`));
      process.exit(1);
    }
  }

  // De-duplicate by URL
  const uniqueUrls = new Set();
  streamsToCheck = streamsToCheck.filter(s => {
    const url = s.url || s.streamUrl;
    if (!url || uniqueUrls.has(url)) return false;
    uniqueUrls.add(url);
    // standardize url property
    s.url = url;
    return true;
  });

  if (streamsToCheck.length === 0) {
    console.log(chalk.yellow('  ⚠ No streams found to check.'));
    return;
  }

  console.log(chalk.bold.cyan(`  🚀 Initializing Checker for ${streamsToCheck.length} stream(s)...`));
  const ora = require('ora');
  const spinner = ora('Starting browser environment...').start();
  
  try {
    await startCheckerEnv();
    spinner.succeed('Browser environment ready!');
  } catch (err) {
    spinner.fail(`Failed to start browser: ${err.message}`);
    return;
  }

  console.log('');
  
  const results = {
    active: [],
    dead: []
  };

  // Process sequentially to be gentle on the browser and CPU
  // We can do concurrency later if needed
  for (let i = 0; i < streamsToCheck.length; i++) {
    const stream = streamsToCheck[i];
    const type = stream.url.includes('.m3u8') ? 'HLS'  : stream.url.includes('.mpd') ? 'DASH' : 'RAW';
    const statusText = `[${i+1}/${streamsToCheck.length}] Checking ${type}: ${stream.url.substring(0, 60)}...`;
    
    const checkSpinner = ora(statusText).start();
    
    try {
      const res = await checkStream(stream);
      if (res.status === 'success') {
        checkSpinner.succeed(chalk.green(`[ACTIVE] ${stream.url.substring(0, 60)}...`));
        results.active.push(stream);
      } else {
        checkSpinner.fail(chalk.red(`[DEAD] ${stream.url.substring(0, 60)}... (${res.details})`));
        results.dead.push({ stream, error: res.details });
      }
    } catch (err) {
      checkSpinner.fail(chalk.red(`[ERROR] ${stream.url.substring(0, 60)}... (${err.message})`));
      results.dead.push({ stream, error: err.message });
    }
  }

  console.log('');
  console.log(chalk.bold.cyan('  ══════════════════════════════════════════════'));
  console.log(chalk.bold.white('  📊 CHECKER RESULTS SUMMARY'));
  console.log(chalk.bold.cyan('  ══════════════════════════════════════════════'));
  console.log(chalk.green(`  ✅ Active Streams : ${results.active.length}`));
  console.log(chalk.red(`  ❌ Dead Streams   : ${results.dead.length}`));
  console.log(chalk.bold.cyan('  ══════════════════════════════════════════════'));
  console.log('');

  // Save active streams
  if (results.active.length > 0) {
    let outFile = 'working-streams.json';
    const saveIdx = args.indexOf('--save');
    
    if (saveIdx !== -1 && args[saveIdx + 1]) {
      outFile = args[saveIdx + 1];
      if (!outFile.endsWith('.json')) outFile += '.json';
    } else if (inputFile && !inputFile.startsWith('http')) {
      // Auto-generate name based on input file
      const path = require('path');
      const dir = path.dirname(inputFile);
      const ext = path.extname(inputFile);
      const base = path.basename(inputFile, ext);
      outFile = path.join(dir, `${base}-working${ext || '.json'}`);
    } else {
      // Fallback for direct URL input
      outFile = `working-streams-${Date.now()}.json`;
    }

    fs.writeFileSync(outFile, JSON.stringify(results.active, null, 2), 'utf8');
    console.log(chalk.green(`  💾 Saved working streams to: ${outFile}`));
  }

  await stopCheckerEnv();
}

main().catch(async (err) => {
  console.error(chalk.red(`\n  ✗ Fatal Error: ${err.message}`));
  await stopCheckerEnv();
  process.exit(1);
});
