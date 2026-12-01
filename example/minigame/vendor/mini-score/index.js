const table = require('./tables.json')

function pointsFor(kind) {
  const value = table[kind]
  if (typeof value !== 'number') {
    throw new Error('unknown score ' + kind)
  }
  return value
}

module.exports = { pointsFor, table }
