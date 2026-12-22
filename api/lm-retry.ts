import { deliverLmRetry, lmRetryQueue, type LmRetry } from '../server/lib/lmWeekendService.js';

export default lmRetryQueue.handleNodeCallback<LmRetry>(async message => {
  await deliverLmRetry(message);
}, { retry: (_, metadata) => metadata.deliveryCount < 3 ? { afterSeconds: 30 } : { acknowledge: true } });
