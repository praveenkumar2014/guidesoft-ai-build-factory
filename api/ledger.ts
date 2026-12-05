import snapshot from "./snapshot.json" with { type: "json" };

export default function handler(_req: unknown, res: { status: (code: number) => { json: (body: unknown) => void } }) {
  res.status(200).json({
    ledger: snapshot.ledger,
    concurrency: snapshot.concurrency,
    agents: snapshot.agents
  });
}
