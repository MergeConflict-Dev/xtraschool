/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { BaseHttpRequest } from './core/BaseHttpRequest';
import type { OpenAPIConfig } from './core/OpenAPI';
import { FetchHttpRequest } from './core/FetchHttpRequest';
import { AuthService } from './services/AuthService';
import { EvaluationService } from './services/EvaluationService';
import { HealthService } from './services/HealthService';
import { SearchService } from './services/SearchService';
import { SettingsService } from './services/SettingsService';
import { SpellbeeService } from './services/SpellbeeService';
import { UsersService } from './services/UsersService';
type HttpRequestConstructor = new (config: OpenAPIConfig) => BaseHttpRequest;
export class ApiClient {
  public readonly auth: AuthService;
  public readonly evaluation: EvaluationService;
  public readonly health: HealthService;
  public readonly search: SearchService;
  public readonly settings: SettingsService;
  public readonly spellbee: SpellbeeService;
  public readonly users: UsersService;
  public readonly request: BaseHttpRequest;
  constructor(config?: Partial<OpenAPIConfig>, HttpRequest: HttpRequestConstructor = FetchHttpRequest) {
    this.request = new HttpRequest({
      BASE: config?.BASE ?? '',
      VERSION: config?.VERSION ?? '0.1.0',
      WITH_CREDENTIALS: config?.WITH_CREDENTIALS ?? false,
      CREDENTIALS: config?.CREDENTIALS ?? 'include',
      TOKEN: config?.TOKEN,
      USERNAME: config?.USERNAME,
      PASSWORD: config?.PASSWORD,
      HEADERS: config?.HEADERS,
      ENCODE_PATH: config?.ENCODE_PATH,
    });
    this.auth = new AuthService(this.request);
    this.evaluation = new EvaluationService(this.request);
    this.health = new HealthService(this.request);
    this.search = new SearchService(this.request);
    this.settings = new SettingsService(this.request);
    this.spellbee = new SpellbeeService(this.request);
    this.users = new UsersService(this.request);
  }
}
