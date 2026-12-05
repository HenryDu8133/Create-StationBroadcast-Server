

module.exports = {
  apps : [{
    name   : "station-cloud-server",
    script : "./server.js",
    env: {
      NODE_ENV: "production"
    }
  }]
}
