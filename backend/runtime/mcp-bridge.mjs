#!/usr/bin/env node
import readline from "node:readline";
import { FactoryDatabase } from "../core/db.ts";

const dbPath = process.env.FACTORY_DB_PATH || "/Users/mac/Workspace/00-CONTROL-CENTER/factory-platform/data/factory.db";
const db = new FactoryDatabase(dbPath);

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  if (!line.trim()) return;
  try {
    const req = JSON.parse(line);
    if (req.method === "initialize") {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            protocolVersion: "2024-11-05",
            serverInfo: { name: "guidesoft-factory-mcp", version: "1.0.0" },
            capabilities: { tools: {} }
          }
        }) + "\n"
      );
    } else if (req.method === "tools/list") {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            tools: [
              { name: "list_projects", description: "List all registered isolated factory projects", inputSchema: { type: "object", properties: {} } },
              { name: "get_task_ledger", description: "Get completed, running, blocked, and pending ledger counts", inputSchema: { type: "object", properties: {} } }
            ]
          }
        }) + "\n"
      );
    } else if (req.method === "tools/call") {
      const name = req.params?.name;
      const data = name === "get_task_ledger" ? db.getTaskLedgerSummary() : db.listProjects();
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] }
        }) + "\n"
      );
    }
  } catch (err) {
    process.stderr.write(String(err) + "\n");
  }
});
