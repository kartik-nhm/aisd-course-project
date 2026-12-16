import schema from './schema.js';

export const {
  VACP_NODE_KINDS,
  VACP_EDGE_RELATIONS,
  VACP_RISK_LEVELS,
  VACP_EXECUTE_STATUSES,
  VACP_AGGREGATION_OPS,
  VACP_SORT_DIRECTIONS,
  MAX_INSPECT_DATA_LIMIT,
  DEFAULT_INSPECT_DATA_LIMIT,
  CapabilityGraphSchema,
  StateSnapshotSchema,
  ActionDescriptorSchema,
  ExecuteRequestSchema,
  ExecuteResponseSchema,
  InspectDataQuerySchema,
  InspectDataResultSchema,
  VACP_JSON_SCHEMAS,
  validateCapabilityGraph,
  validateStateSnapshot,
  validateActionDescriptor,
  validateExecuteRequest,
  validateExecuteResponse,
  validateInspectDataQuery,
  validateInspectDataResult,
  validateParamsAgainstSchema,
  computeStateDiff,
} = schema;

export default schema;
