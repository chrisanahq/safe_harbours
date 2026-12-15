// /llms.txt: a plain-text guide to the site for AI agents. What it says is in
// lib/llms-txt.ts; this endpoint reads D1 and answers.
//
// Built live from D1 on request, like sitemap.xml.ts, so it lists every published
// article and open job (agents may keep a copy for up to an hour). It was a hand-written
// file in public/ and fell behind: it named 12 of the 26 articles and no job.
// Every list below degrades to empty on a D1 failure, so this never 500s.
import type { APIRoute } from 'astro';
import { listArticles } from '../lib/articles';
import { todayInOrg } from '../lib/dates';
import { jobPages as loadJobs } from '../lib/careers';
import { llmsTxt } from '../lib/llms-txt';

export const prerender = false;

export const GET: APIRoute = async () => {
  const [articles, jobPages] = await Promise.all([listArticles(), loadJobs().catch(() => [])]);
  return new Response(llmsTxt({ articles, jobPages, today: todayInOrg() }), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      // Same as the sitemap: agents may cache for an hour; content is live from D1 on a miss.
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
