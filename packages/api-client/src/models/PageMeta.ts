/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
/**
 * List metadata. SH-012 builds the keyset helper that populates it.
 */
export type PageMeta = {
  has_more?: boolean;
  /**
   * Opaque. Pass back as ?cursor=. Null on the last page.
   */
  next_cursor?: (string | null);
  request_id?: (string | null);
  /**
   * Only when ?include_total=true — it costs a second query.
   */
  total?: (number | null);
};
