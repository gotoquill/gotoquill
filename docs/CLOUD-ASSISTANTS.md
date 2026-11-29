# Connecting a remote assistant to Local

Local can expose Streamable HTTP with `gotoquill mcp --http`, or use `gotoquill tunnel` for a temporary HTTPS endpoint. Use the endpoint and pairing flow shown by your local CLI. Never paste pairing codes into issues or logs. Keep the machine awake while requests are pending.

For sealed-link transport in this mode, configure your own [relay](../relay/README.md) with `GOTOQUILL_RELAY_URL` and `GOTOQUILL_RELAY_TYPE=gotoquill`. Remote mode requires an explicit relay URL. The relay receives ciphertext; Local retains document processing and keys on your machine. Keep signing links private and obtain human UI consent.

Gotoquill Cloud is a separate hosted service. See the [connection guide](https://gotoquill.com/docs/connect/) and [Privacy](https://gotoquill.com/privacy/). Connecting or changing destinations does not migrate pending requests, PDFs or keys.

Local MCP uses the in-chat card by default when the connected host advertises
MCP Apps. Card calls carry page images and the signature through the host.
Without that capability, `request_signature` uses the encrypted sealed link,
while `sign_pdf` opens a browser page and waits. Explicit `delivery="link"`
selects the encrypted link in any host. See [Local MCP Apps](LOCAL-MCP-APPS.md).
