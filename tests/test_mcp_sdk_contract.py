"""The minimum SDK must support metadata on MCP Apps resources."""
import inspect

from gotoquill.mcp_server import _Server


def test_resource_decorator_accepts_metadata():
    assert 'meta' in inspect.signature(_Server.resource).parameters
