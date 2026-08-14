import { describe, expect, it } from 'vitest';
import { BoundedBatchQueue } from '../electron/recording/queue';

describe('BoundedBatchQueue', () => {
  it('drops the oldest item and emits bounded batches', () => {
    const queue = new BoundedBatchQueue<number>(3);
    expect(queue.push(1)).toBeUndefined();
    queue.push(2);
    queue.push(3);
    expect(queue.push(4)).toBe(1);
    expect(queue.length).toBe(3);
    expect(queue.take(2)).toEqual([2, 3]);
    expect(queue.take(2)).toEqual([4]);
  });

  it('rejects invalid capacities', () => {
    expect(() => new BoundedBatchQueue(0)).toThrow(/capacity/);
  });
});
