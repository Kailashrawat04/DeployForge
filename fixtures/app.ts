import http from 'node:http'
const revision: string = 'REV'
const healthy: boolean = revision !== 'B'
const server=http.createServer((req,res)=>{
 res.setHeader('X-Revision',revision)
 res.setHeader('Cache-Control','no-store')
 if(req.url==='/health'){
 res.writeHead(healthy?200:503,{'content-type':'application/json'})
 return res.end(JSON.stringify({revision,healthy,message:healthy?'OK':'Required dependency unavailable'}))
 }
 res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
 res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>Orbit · '+revision+'</title><style>body{display:grid;place-items:center;min-height:95vh;background:#141226;color:white;font:18px system-ui}main{padding:3em;border:1px solid #595376;border-radius:24px}b{color:#ab93ff}h1{font-size:clamp(35px,6vw,76px)}</style><main><b>◉ &nbsp; ORBIT / NODE.JS</b><h1>Revision '+revision+'</h1><p>Serving requests through DeployForge.</p></main>')
})
server.listen(Number(process.env.PORT??3000),'127.0.0.1',()=>console.log(JSON.stringify(server.address())))
process.on('SIGTERM',()=>server.close())
