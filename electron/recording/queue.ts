/** Small bounded FIFO used to keep high-frequency recording data out of the
 * Electron main-process event loop without allowing unbounded memory growth. */
export class BoundedBatchQueue<T> {
  private readonly items: T[] = [];

  constructor(private readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error('queue capacity must be a positive integer');
    }
  }

  push(item: T): T | undefined {
    const dropped = this.items.length >= this.capacity ? this.items.shift() : undefined;
    this.items.push(item);
    return dropped;
  }

  take(maxItems: number): T[] {
    if (maxItems < 1 || this.items.length === 0) return [];
    return this.items.splice(0, maxItems);
  }

  clear(): void {
    this.items.length = 0;
  }

  get length(): number {
    return this.items.length;
  }
}
