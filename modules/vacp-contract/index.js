/**
 * @smart-telehealth/vacp-contract
 * CommonJS Entry Point
 */

const errors = require('./errors');
const schema = require('./schema');

module.exports = {
  ...errors,
  ...schema,
};
