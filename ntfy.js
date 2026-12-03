const https = require('https');

function createNtfyPublisher({ topic, dryRun, debug, log }) {
  return async function sendNtfy(title, message, priority = 'default') {
    if (!topic) return;
    if (dryRun) {
      log(`[DRY RUN] Would send ntfy: ${title}`);
      return;
    }

    let timer;
    try {
      const encodedTitle = /[^\x00-\x7F]/.test(title)
        ? `=?UTF-8?B?${Buffer.from(title, 'utf8').toString('base64')}?=`
        : title;
      await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: 'ntfy.sh',
          path: `/${encodeURIComponent(topic)}`,
          method: 'POST',
          headers: {
            Title: encodedTitle,
            Priority: priority,
            Tags: 'house',
            'Content-Type': 'text/plain; charset=utf-8'
          }
        }, res => {
          res.on('error', reject);
          res.on('aborted', () => reject(new Error('ntfy response aborted')));
          res.on('end', () => {
            if (res.statusCode >= 200 && res.statusCode < 300) resolve();
            else reject(new Error(`ntfy returned HTTP ${res.statusCode}`));
          });
          res.resume();
        });
        req.on('error', reject);
        // Bound the entire request, including DNS, connection and response body.
        timer = setTimeout(() => {
          const error = new Error('ntfy publish timed out after 10000ms');
          req.destroy(error);
          reject(error);
        }, 10000);
        req.end(message, 'utf8');
      });
      if (debug) log(`Sent ntfy: ${title}`);
    } catch (err) {
      log(`Failed to send ntfy: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }
  };
}

module.exports = { createNtfyPublisher };
