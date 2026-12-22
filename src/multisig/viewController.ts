import {
  ErrSmartContractQuery,
  SmartContractController,
  SmartContractQueryInput
} from '@multiversx/sdk-core';

/**
 * The SDK's controller, for reading views. An answer that arrived and cannot
 * be decoded fails with `answered`: it is what the contract said, not the
 * network failing, and the SDK's error quotes bytes the contract chose, so
 * network.ts must not judge it by its words (22 Dec 2026).
 */
export class ViewController extends SmartContractController {
  async query(options: SmartContractQueryInput): Promise<any[]> {
    const response = await this.runQuery(this.createQuery(options));
    if (response.returnCode !== 'ok') {
      throw new ErrSmartContractQuery(
        response.returnCode,
        response.returnMessage
      );
    }
    try {
      return this.parseQueryResponse(response);
    } catch (error) {
      throw Object.assign(error as Error, { answered: true });
    }
  }
}
