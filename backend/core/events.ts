import { EventEmitter } from "node:events";

export interface FactoryEvent {
  type: "project.updated" | "task.updated" | "queue.updated" | "log.appended" | "ledger.updated";
  projectId?: string;
  payload: unknown;
  timestamp: string;
}

class FactoryEventBus extends EventEmitter {
  emitFactoryEvent(type: FactoryEvent["type"], payload: unknown, projectId?: string): void {
    const evt: FactoryEvent = {
      type,
      projectId,
      payload,
      timestamp: new Date().toISOString()
    };
    this.emit("factory-event", evt);
  }
}

export const factoryBus = new FactoryEventBus();
factoryBus.setMaxListeners(100);
