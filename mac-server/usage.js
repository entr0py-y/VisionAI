/**
 * Keeps a running total of what the app's Claude answers cost, from the figure Claude Code reports
 * with each one (API prices; a Claude plan login is not billed per answer).
 */
const fs = require('fs');

const empty = () => ({ usd: 0, answers: 0, inputTokens: 0, outputTokens: 0 });
const dayOf = (date) => date.toLocaleDateString('en-CA'); // YYYY-MM-DD in this computer's time zone

/** With no `file` the totals live in memory only. */
function createUsageLog(file, now = () => new Date()) {
  let data = { since: dayOf(now()), total: empty(), days: {} };
  if (file) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved?.total && saved?.days) data = saved;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn(`[Usage] Could not read ${file} (${error.message}); keeping a copy and starting again.`);
        try { fs.renameSync(file, `${file}.bad`); } catch {}
      }
    }
  }

  return {
    add(usage) {
      if (!usage) return;
      const today = dayOf(now());
      data.days[today] ||= empty();
      for (const bucket of [data.total, data.days[today]]) {
        bucket.usd += Number(usage.cost_usd) || 0;
        bucket.answers += 1;
        bucket.inputTokens += Number(usage.prompt_tokens) || 0;
        bucket.outputTokens += Number(usage.completion_tokens) || 0;
      }
      if (!file) return;
      try {
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
        fs.renameSync(`${file}.tmp`, file);
      } catch (error) {
        console.warn(`[Usage] Could not save the totals (${error.message}).`);
      }
    },
    summary: () => ({ since: data.since, total: data.total, today: data.days[dayOf(now())] || empty() }),
  };
}

module.exports = { createUsageLog };
