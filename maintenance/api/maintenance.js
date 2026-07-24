export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Retry-After', '900');

  if (req.url === '/health') {
    return res.status(503).json({
      ok: false,
      maintenance: true,
    });
  }

  res
    .status(503)
    .setHeader('Content-Type', 'text/html; charset=utf-8')
    .send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex">
  <title>ProofReady maintenance</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fdf6ee;color:#1f2937;font-family:Inter,system-ui,sans-serif}
    main{max-width:520px;padding:40px;text-align:center}
    h1{font-size:30px;margin:0 0 12px}
    p{font-size:17px;line-height:1.6;color:#4b5563}
  </style>
</head>
<body><main><h1>We’ll be back shortly</h1><p>ProofReady is completing scheduled database maintenance. Please save this page and try again in a few minutes.</p></main></body>
</html>`);
}
