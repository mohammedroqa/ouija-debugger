"""Unit tests for the CloudWatch publisher's bounded transient retry behavior."""
from unittest.mock import Mock

import pytest
from botocore.exceptions import ClientError

from publish_task0_events import put_log_events_with_retry


def error(status):
    return ClientError(
        {"Error": {"Code": str(status), "Message": "request error"}, "ResponseMetadata": {"HTTPStatusCode": status}},
        "PutLogEvents",
    )


def test_retries_http_408_then_returns_success(monkeypatch):
    logs = Mock()
    logs.put_log_events.side_effect = [error(408), {"accepted": True}]
    sleep = Mock()
    monkeypatch.setattr("publish_task0_events.time.sleep", sleep)

    result = put_log_events_with_retry(logs, "group", "stream", [{"timestamp": 1, "message": "test"}])

    assert result == {"accepted": True}
    assert logs.put_log_events.call_count == 2
    sleep.assert_called_once_with(1)


def test_does_not_retry_authorization_error():
    logs = Mock()
    logs.put_log_events.side_effect = error(403)

    with pytest.raises(ClientError):
        put_log_events_with_retry(logs, "group", "stream", [])

    assert logs.put_log_events.call_count == 1


def test_http_408_stops_after_five_attempts(monkeypatch):
    logs = Mock()
    logs.put_log_events.side_effect = error(408)
    monkeypatch.setattr("publish_task0_events.time.sleep", Mock())

    with pytest.raises(ClientError):
        put_log_events_with_retry(logs, "group", "stream", [])

    assert logs.put_log_events.call_count == 5
