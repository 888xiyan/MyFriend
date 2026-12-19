/**
 * 第 2 层：网关与编排层 — 指令排队、抢占与中断控制器。
 */

export class CommandQueue {
  constructor({ maxDepth = 8 } = {}) {
    this.maxDepth = maxDepth;
    this.items = [];
    this.epoch = 0; // 每次中断/抢占自增，用于让在途旧请求自动失效
  }

  enqueue(command, { preempt = false } = {}) {
    if (preempt) {
      this.epoch += 1;
      this.items = [];
    }
    if (this.items.length >= this.maxDepth) {
      this.items.shift();
    }
    const item = { ...command, epoch: this.epoch, enqueuedAt: Date.now() };
    this.items.push(item);
    return item;
  }

  dequeue() {
    return this.items.shift() ?? null;
  }

  interrupt() {
    this.epoch += 1;
    this.items = [];
    return this.epoch;
  }

  isStale(epoch) {
    return epoch !== this.epoch;
  }

  get size() {
    return this.items.length;
  }
}
