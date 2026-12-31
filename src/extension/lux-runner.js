import { DownloadRunner, killProcessTree } from './download-runner.js';
import { createLuxAdapter } from './adapters/lux-adapter.js';

export { killProcessTree };
export { probeLuxStreams, pickBestStream, isAsciiProgressLine, parseProgressInfo } from './adapters/lux-adapter.js';

/**
 * 兼容包装：B 站 LuxRunner = 平台无关 DownloadRunner + LuxAdapter
 * 默认 platform 为 bilibili，保持原有 runBatch/runRetry 调用签名与行为完全不变。
 */
export class LuxRunner extends DownloadRunner {
  constructor({ post, getLuxBin, spawnImpl }) {
    const adapter = createLuxAdapter({ getLuxBin });
    super({ post, defaultAdapter: adapter, spawnImpl });
  }
}
