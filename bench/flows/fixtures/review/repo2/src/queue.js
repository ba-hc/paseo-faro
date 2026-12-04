export function takeNext(queue) {
  return queue.shift() ?? null;
}
