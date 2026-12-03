import asyncio
from types import SimpleNamespace

import pytest
from langgraph.types import Command
from agent import McpTools, build_graph


class FakeTools:
    def __init__(self, statuses):
        self.statuses = iter(statuses)
        self.created = 0
        self.checked = []

    async def call(self, name, arguments):
        if name == "request_signature":
            self.created += 1
            return {"request_id": "dana_request", "status": "pending"}
        assert name == "get_signature_status"
        self.checked.append(arguments["request_id"])
        return {"status": next(self.statuses)}


@pytest.mark.parametrize("terminal", ["completed", "declined", "expired", "cancelled"])
def test_resume_does_not_create_or_sign_again(terminal):
    async def run():
        tools = FakeTools(["pending", terminal])
        graph = build_graph(tools)
        config = {"configurable": {"thread_id": "dana"}}
        first = await graph.ainvoke({"pdf_path": "sample_contract.pdf"}, config)
        assert first["__interrupt__"]
        assert tools.created == 1 and tools.checked == []
        second = await graph.ainvoke(Command(resume={"status": "completed"}), config)
        assert second["__interrupt__"] and second["status"] == "pending"
        third = await graph.ainvoke(Command(resume=True), config)
        assert not third.get("__interrupt__") and third["status"] == terminal
        assert tools.created == 1 and tools.checked == ["dana_request", "dana_request"]
    asyncio.run(run())


def test_existing_request_is_reused():
    async def run():
        tools = FakeTools(["completed"])
        graph = build_graph(tools)
        config = {"configurable": {"thread_id": "noam"}}
        await graph.ainvoke({"request_id": "noam_request", "status": "pending"}, config)
        await graph.ainvoke(Command(resume=True), config)
        assert tools.created == 0 and tools.checked == ["noam_request"]
    asyncio.run(run())


@pytest.mark.parametrize("structured", [True, False])
def test_official_mcp_result_adapter(structured):
    class Session:
        async def call_tool(self, name, args):
            return SimpleNamespace(isError=False, structuredContent={"status": "pending"} if structured else None,
                                   content=[SimpleNamespace(type="text", text='{"status":"pending"}')])
    assert asyncio.run(McpTools(Session()).call("get_signature_status", {})) == {"status": "pending"}


def test_tool_failure_does_not_expose_raw_response():
    class Session:
        async def call_tool(self, name, args):
            return SimpleNamespace(isError=True, structuredContent={"error": "private fixture detail"})
    with pytest.raises(RuntimeError, match="^The signing tool could not complete the request.$"):
        asyncio.run(McpTools(Session()).call("request_signature", {}))
