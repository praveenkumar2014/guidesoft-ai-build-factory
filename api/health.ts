export default function handler(_req: unknown, res: { status: (code: number) => { json: (body: unknown) => void } }) {
  res.status(200).json({
    ok: true,
    service: "guidesoft-ai-build-factory",
    mode: "vercel-serverless",
    concurrency: { maxConcurrent: 12, activeCount: 0, activeProjectIds: [] }
  });
}
