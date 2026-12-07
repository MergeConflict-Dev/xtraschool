/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { Envelope_SpellBeeSettingsOut_ } from '../models/Envelope_SpellBeeSettingsOut_';
import type { SpellBeeSettingsIn } from '../models/SpellBeeSettingsIn';
import type { CancelablePromise } from '../core/CancelablePromise';
import type { BaseHttpRequest } from '../core/BaseHttpRequest';
export class SettingsService {
  constructor(public readonly httpRequest: BaseHttpRequest) {}
  /**
   * Which Spell Bee scopes an examiner may run
   * @returns Envelope_SpellBeeSettingsOut_ Successful Response
   * @throws ApiError
   */
  public getSpellbeeSettings(): CancelablePromise<Envelope_SpellBeeSettingsOut_> {
    return this.httpRequest.request({
      method: 'GET',
      url: '/api/settings/spellbee',
    });
  }
  /**
   * Choose which Spell Bee scopes an examiner may run
   * Change them, and write a line saying who did.
   *
   * Duplicates in the list are harmless and collapse; an empty list cannot
   * reach here (`min_length=1`), and is refused again below in case that
   * constraint is ever loosened without this being reconsidered.
   * @returns Envelope_SpellBeeSettingsOut_ Successful Response
   * @throws ApiError
   */
  public putSpellbeeSettings({
    requestBody,
  }: {
    requestBody: SpellBeeSettingsIn,
  }): CancelablePromise<Envelope_SpellBeeSettingsOut_> {
    return this.httpRequest.request({
      method: 'PUT',
      url: '/api/settings/spellbee',
      body: requestBody,
      mediaType: 'application/json',
      errors: {
        422: `Validation Error`,
      },
    });
  }
}
