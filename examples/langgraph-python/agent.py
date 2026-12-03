"""A signing workflow with a checkpoint before the human pause."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any, Protocol, TypedDict

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt


class Tools(Protocol):
    async def call(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]: ...


class SigningState(TypedDict, total=False):
    pdf_path: str
    request_id: str
    sign_url: str
    status: str
    signed_pdf_path: str


class McpTools:
    def __init__(self, session):
        self.session = session

    async def call(self, name, arguments):
        result = await self.session.call_tool(name, arguments)
        data = getattr(result, "structuredContent", None)
        if not data:
            data = next((json.loads(c.text) for c in result.content if c.type == "text"), {})
        if result.isError or data.get("error"):
            # Server errors can contain local details. Do not echo the raw response.
            raise RuntimeError("The signing tool could not complete the request.")
        return data


def build_graph(tools: Tools, checkpointer=None):
    async def create_request(state: SigningState):
        if state.get("request_id"):
            return {}  # Reuse a request restored by the caller.
        result = await tools.call("request_signature", {
            "pdf_path": state["pdf_path"], "signer_name": "Dana Cohen",
            "delivery": "page", "open_browser": True, "wait_seconds": 0,
        })
        if result.get("error") or not result.get("request_id"):
            raise RuntimeError("No signing request was created.")
        return {key: result[key] for key in ("request_id", "status", "sign_url") if key in result}

    async def wait_for_human(state: SigningState):
        # Resume restarts this node. Creation belongs in the previous checkpointed node.
        interrupt({"request_id": state["request_id"], "message": "Sign or decline in the signing page, then resume to check."})
        # A resume value is a wake signal, never evidence of consent or a signature.
        result = await tools.call("get_signature_status", {"request_id": state["request_id"]})
        if result.get("error") or result.get("status") not in {"pending", "completed", "declined", "expired", "cancelled"}:
            raise RuntimeError("The signing status is unavailable.")
        return {key: result[key] for key in ("status", "signed_pdf_path") if key in result}

    graph = StateGraph(SigningState)
    graph.add_node("create_request", create_request)
    graph.add_node("wait_for_human", wait_for_human)
    graph.add_edge(START, "create_request")
    graph.add_conditional_edges("create_request", lambda s: "wait_for_human" if s.get("status", "pending") == "pending" else END)
    graph.add_conditional_edges("wait_for_human", lambda s: "wait_for_human" if s["status"] == "pending" else END)
    return graph.compile(checkpointer=checkpointer or InMemorySaver())


async def main():
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    sample = Path(__file__).resolve().parents[1] / "sample_contract.pdf"
    parameters = StdioServerParameters(command="gotoquill", args=["mcp"])
    async with stdio_client(parameters) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            graph = build_graph(McpTools(session))
            config = {"configurable": {"thread_id": "dana_signing"}}
            result = await graph.ainvoke({"pdf_path": str(sample)}, config)
            while result.get("__interrupt__"):
                await asyncio.to_thread(input, "After signing or declining in the browser, press Enter to check. ")
                result = await graph.ainvoke(Command(resume=True), config)
            print("Signing status:", result["status"])


if __name__ == "__main__":
    asyncio.run(main())
