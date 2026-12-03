# Pause a signing workflow

This example uses LangGraph and the official MCP Python client. It needs no language model or API key. The real path starts an installed Local Gotoquill process and opens the built in sample contract in your browser. Only a human can sign or decline there.

From the repository root, install the example dependencies and run:

```sh
uv run --no-project --with-requirements examples/langgraph-python/requirements.txt python examples/langgraph-python/agent.py
```

Keep the process open. After signing or declining, press Enter. The example calls `Command(resume=True)` with the same `thread_id`, checks `get_signature_status`, and pauses again if the request is pending. It never treats the resume value as a signature. It prints status only. The signing link stays in graph state and is not printed. Configure Local Gotoquill before running and ensure `gotoquill` is on PATH. The MCP process must share the machine where the browser can reach the local signing page.

The creation node stores `request_id` in a checkpoint before the waiting node calls `interrupt()`. Resuming reruns the interrupting node from its start. Creation is deliberately in a separate node, which also checks for an existing request ID. Ordinary resumes therefore do not create duplicate signing requests. A process crash between remote creation and checkpoint storage remains a separate failure window. Reconcile an existing request before retrying creation after such a crash.

This sample uses `InMemorySaver`, so checkpoints last only for this process. A service needs durable checkpoints and a durable request creation strategy. Do not log whole graph states because they can contain signing links and local file paths. The graph can be called by an agent after it selects a document; no model provider is required for this example.

Run the offline test:

```sh
uv run --no-project --with-requirements examples/langgraph-python/requirements.txt pytest examples/langgraph-python -q
```

The tests use a fake MCP tool and need no network or API keys after dependency installation. Completed responses are synthetic fixtures and do not sign any PDF. Real browser consent and an installed MCP process still need a manual run.

See [LangGraph interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts) for checkpoint and resume behavior and the [official MCP Python client](https://github.com/modelcontextprotocol/python-sdk/tree/v1.26.0) for the client API.
