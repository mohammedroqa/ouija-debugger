"""Offline regression tests for the Task 0 shell runner controls."""
import json
import os
from pathlib import Path
import subprocess
import sys
from unittest.mock import Mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent / 'task0-evidence'))
import phase_common

ROOT = Path(__file__).resolve().parent
HELPER = ROOT / "task0-evidence/lib-phase-common.sh"


def run_bash(script, env=None, cwd=ROOT):
    environment = os.environ.copy()
    environment.setdefault("PYTHON", "python3")
    environment.setdefault("RUN_PREFIX", "task0")
    environment.setdefault("EVENT_COUNT", "10000")
    environment.setdefault("EXPECTED_EXHAUSTION_COUNT", "-1")
    environment.setdefault("INGEST_FN", "test-ingest")
    environment.setdefault("INGEST_LOG_GROUP", "test-log-group")
    environment.update(env or {})
    return subprocess.run(
        ["bash", "-c", f'set -Eeuo pipefail; source "{HELPER}"; {script}'],
        cwd=cwd, env=environment, text=True, capture_output=True, check=False,
    )


def test_official_workload_defaults_are_preserved():
    result = run_bash('printf "%s %s %s" "$EVENT_COUNT" "$RUN_PREFIX" "$SMOKE_TEST"')
    assert result.returncode == 0, result.stderr
    assert result.stdout.endswith("10000 task0 false")


def test_smoke_workload_has_separate_labels():
    result = run_bash(
        'printf "%s %s %s %s" "$EVENT_COUNT" "$RUN_LABEL_BASELINE" "$RUN_LABEL_A" "$SMOKE_TEST"',
        {"EVENT_COUNT": "1000", "RUN_PREFIX": "task0-smoke"},
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.endswith("1000 task0-smoke-baseline task0-smoke-a true")


def test_smoke_workload_cannot_use_final_run_prefix():
    result = run_bash(":", {"EVENT_COUNT": "1000", "RUN_PREFIX": "task0"})
    assert result.returncode == 2
    assert 'requires RUN_PREFIX containing "smoke"' in result.stderr


def test_quiet_checks_require_progress_then_stability():
    result = run_bash(
        "! retry_is_quiet 0 0 10; ! retry_is_quiet 5 -1 0; "
        "! retry_is_quiet 5 5 0; retry_is_quiet 5 5 1"
    )
    assert result.returncode == 0, result.stderr


def test_expected_exhaustions_cover_all_smoke_batches_and_groups():
    assert phase_common.expected_exhaustion_count({
        'publishedEvents': 1000, 'batchSize': 500, 'eventsPerService': 40,
    }) == 6
    assert phase_common.expected_exhaustion_count({
        'publishedEvents': 10000, 'batchSize': 500, 'eventsPerService': 40,
    }) == 60
    assert phase_common.expected_exhaustion_count({
        'publishedEvents': 1001, 'batchSize': 500, 'eventsPerService': 40,
    }) == 9


def test_explicit_expected_count_does_not_accept_early_quiet_count():
    result = run_bash(
        "! retry_is_quiet 2 2 20; retry_is_quiet 6 6 1",
        {"EXPECTED_EXHAUSTION_COUNT": "6"},
    )
    assert result.returncode == 0, result.stderr


def test_candidate_a_waits_for_expected_dlq_messages_and_exhaustions():
    script = (ROOT / 'task0-evidence/run-phase2.sh').read_text()
    assert 'current >= EXPECTED_EXHAUSTION_COUNT && count >= EXPECTED_DLQ_MESSAGES' in script
    assert '--skip-duplicate-test' in script
    assert 'wait_retries\n  current=$current' not in script


def test_candidate_b_metric_threshold_uses_publisher_metadata_not_batch_size():
    script = (ROOT / 'task0-evidence/run-phase3.sh').read_text()
    assert 'BATCH_SIZE' not in script
    assert 'set_expected_exhaustions' in script
    assert 'EXPECTED_METRIC_SUM=$EXPECTED_EXHAUSTION_COUNT' in script


def test_reconciliation_requires_exact_source_count_and_no_integrity_errors(tmp_path):
    report = {
        "sourceEvents": 1000,
        "missingCount": 0,
        "duplicateIdCount": 0,
        "wrongGroupCount": 0,
    }
    path = tmp_path / "report.json"
    path.write_text(json.dumps(report))
    result = run_bash(f'reconcile_is_complete "{path}" 1000')
    assert result.returncode == 0, result.stderr
    for field in ("missingCount", "duplicateIdCount", "wrongGroupCount"):
        report[field] = 1
        path.write_text(json.dumps(report))
        result = run_bash(f'reconcile_is_complete "{path}" 1000')
        assert result.returncode != 0
        report[field] = 0


def test_publisher_record_is_read_from_the_exact_logged_path(tmp_path):
    record = tmp_path / "run-info.json"
    record.write_text(json.dumps({
        "expectedEvents": 1000, "publishedEvents": 1000,
        "runId": "task0-smoke-a-test", "logStream": "task0-smoke-a-test",
    }))
    log = tmp_path / "publisher.log"
    log.write_text(f"PUBLISH COMPLETE\nRun information saved to: {record}\n")
    result = run_bash(
        f'load_published_run "{log}" 1000; printf "%s %s" "$RUN_ID" "$LOG_STREAM"',
        {"EVENT_COUNT": "1000", "RUN_PREFIX": "task0-smoke"},
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.endswith("task0-smoke-a-test task0-smoke-a-test")


def test_publisher_record_rejects_a_partial_run(tmp_path):
    record = tmp_path / "run-info.json"
    record.write_text(json.dumps({
        "expectedEvents": 1000, "publishedEvents": 900,
        "runId": "task0-smoke-a-test", "logStream": "task0-smoke-a-test",
    }))
    log = tmp_path / "publisher.log"
    log.write_text(f"Run information saved to: {record}\n")
    result = run_bash(f'load_published_run "{log}" 1000')
    assert result.returncode != 0


def test_access_denied_requires_actual_evidence():
    with pytest.raises(ValueError, match='No AccessDenied'):
        phase_common.require_access_denied({'events': []})
    assert phase_common.require_access_denied({'events': [{'message': 'AccessDenied'}]}) == 1


def mock_aws(tmp_path, script):
    mock = tmp_path / "aws"
    mock.write_text(script)
    mock.chmod(0o755)
    return {"PATH": str(tmp_path) + os.pathsep + os.environ["PATH"]}


def test_candidate_a_preflight_rejects_detached_dlq_before_failure_injection(tmp_path):
    env = mock_aws(tmp_path, '#!/usr/bin/env bash\nprintf "None\\n"\n')
    result = run_bash("require_dlq_state attached", env)
    assert result.returncode == 1
    assert "requires an attached Lambda DLQ" in result.stderr


def test_candidate_b_preflight_rejects_attached_dlq_before_failure_injection(tmp_path):
    env = mock_aws(tmp_path, '#!/usr/bin/env bash\nprintf "arn:aws:sqs:test-queue\\n"\n')
    result = run_bash("require_dlq_state detached", env)
    assert result.returncode == 1

def test_candidate_b_script_rejects_attached_dlq_before_deny(tmp_path):
    calls = tmp_path / "aws-calls"
    env = mock_aws(tmp_path, """#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$AWS_CALL_LOG"
case "$*" in
  "sts get-caller-identity"*) printf '123456789012\\n' ;;
  "lambda get-function-configuration"*)
    if [[ "$*" == *DeadLetterConfig.TargetArn* ]]; then
      printf 'arn:aws:sqs:test-queue\\n'
    else
      printf 'arn:aws:iam::123456789012:role/test-role\\n'
    fi ;;
  "dynamodb describe-table"*) printf 'arn:aws:dynamodb:region:123456789012:table/test\\n' ;;
  "iam list-role-policies"*) printf 'False\n' ;;
  *) printf 'unexpected AWS call: %s\\n' "$*" >&2; exit 2 ;;
esac
""")
    env.update({"EVENT_COUNT": "1000", "RUN_PREFIX": "task0-smoke",
                "PYTHON": "python3", "AWS_CALL_LOG": str(calls)})
    result = subprocess.run(
        ["bash", str(ROOT / "task0-evidence/run-phase3.sh")],
        cwd=ROOT, env={**os.environ, **env}, text=True, capture_output=True, check=False,
    )
    assert result.returncode == 1, result.stderr
    assert "requires a detached Lambda DLQ" in result.stderr
    assert "put-role-policy" not in calls.read_text()


def test_candidate_a_script_rejects_detached_dlq_before_deny(tmp_path):
    calls = tmp_path / "aws-calls"
    env = mock_aws(tmp_path, """#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$AWS_CALL_LOG"
case "$*" in
  "sts get-caller-identity"*) printf '123456789012\\n' ;;
  "lambda get-function-configuration"*)
    if [[ "$*" == *DeadLetterConfig.TargetArn* ]]; then
      printf 'None\\n'
    else
      printf 'arn:aws:iam::123456789012:role/test-role\\n'
    fi ;;
  "dynamodb describe-table"*) printf 'arn:aws:dynamodb:region:123456789012:table/test\\n' ;;
  "iam list-role-policies"*) printf 'False\n' ;;
  *) printf 'unexpected AWS call: %s\\n' "$*" >&2; exit 2 ;;
esac
""")
    env.update({"EVENT_COUNT": "1000", "RUN_PREFIX": "task0-smoke",
                "PYTHON": "python3", "AWS_CALL_LOG": str(calls)})
    result = subprocess.run(
        ["bash", str(ROOT / "task0-evidence/run-phase2.sh")],
        cwd=ROOT, env={**os.environ, **env}, text=True, capture_output=True, check=False,
    )
    assert result.returncode == 1, result.stderr
    assert "requires an attached Lambda DLQ" in result.stderr
    assert "put-role-policy" not in calls.read_text()


def test_deny_check_reads_every_inline_policy_page():
    iam = Mock()
    iam.get_paginator.return_value.paginate.return_value = [
        {'PolicyNames': ['DefaultPolicy']},
        {'PolicyNames': ['Task0-Temporary-DynamoDB-Write-Deny']},
    ]
    assert phase_common.deny_attached('role', 'Task0-Temporary-DynamoDB-Write-Deny', iam)
    assert not phase_common.deny_attached('role', 'UnrelatedPolicy', iam)
    iam.get_paginator.return_value.paginate.assert_called_with(RoleName='role')


def test_deny_cleanup_verifies_absence_after_deletion(tmp_path):
    calls = tmp_path / 'aws-calls'
    check_log = tmp_path / 'check-log'
    checker = tmp_path / 'check-deny'
    checker.write_text("""#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$CHECK_LOG"
if [[ -f "$AWS_CALL_LOG" ]]; then exit 1; fi
exit 0
""")
    checker.chmod(0o755)
    env = mock_aws(tmp_path, """#!/usr/bin/env bash
printf '%s\n' "$*" >> "$AWS_CALL_LOG"
if [[ "$1 $2" == "iam delete-role-policy" ]]; then exit 0; fi
printf 'unexpected AWS call: %s\n' "$*" >&2
exit 2
""")
    env.update({
        'PHASE_DENY_CHECK_COMMAND': str(checker), 'ROLE_NAME': 'test-role',
        'POLICY_NAME': 'Task0-Temporary-DynamoDB-Write-Deny',
        'AWS_CALL_LOG': str(calls), 'CHECK_LOG': str(check_log),
    })
    result = run_bash('remove_temporary_deny', env)
    assert result.returncode == 0, result.stderr
    assert 'iam delete-role-policy' in calls.read_text()
    assert len(check_log.read_text().splitlines()) == 2


def test_existing_deny_blocks_a_new_experiment(tmp_path):
    checker = tmp_path / 'check-deny'
    checker.write_text('#!/usr/bin/env bash\nexit 0\n')
    checker.chmod(0o755)
    result = run_bash('require_deny_absent', {
        'PHASE_DENY_CHECK_COMMAND': str(checker),
        'ROLE_NAME': 'test-role', 'POLICY_NAME': 'test-deny',
    })
    assert result.returncode == 1
    assert 'refusing to replace it' in result.stderr


def test_smoke_evidence_directory_is_separate_from_final_evidence():
    for phase in (2, 3):
        result = run_bash(
            f'EVIDENCE_ROOT="$PWD/task0-evidence"; '
            f'if [[ "$SMOKE_TEST" == true ]]; then '
            f'EVIDENCE_DIR=$(mktemp -d "$EVIDENCE_ROOT/phase{phase}-smoke-XXXXXX"); '
            f'else EVIDENCE_DIR="$EVIDENCE_ROOT/phase{phase}"; fi; '
            'printf "%s" "$EVIDENCE_DIR"',
            {"EVENT_COUNT": "1000", "RUN_PREFIX": "task0-smoke"},
        )
        assert result.returncode == 0, result.stderr
        assert f"phase{phase}-smoke-" in result.stdout
        assert not result.stdout.endswith(f"phase{phase}")


def test_source_count_reads_every_cloudwatch_page():
    logs = Mock()
    logs.get_paginator.return_value.paginate.return_value = [
        {'events': [{'eventId': '1'}, {'eventId': '2'}]},
        {'events': [{'eventId': '3'}]},
    ]
    assert phase_common.source_event_count('group', 'stream', logs) == 3
    logs.get_paginator.return_value.paginate.assert_called_once_with(
        logGroupName='group', logStreamNames=['stream'],
    )


def test_access_denied_polling_survives_initial_log_delay(tmp_path):
    logs = Mock()
    logs.get_paginator.return_value.paginate.side_effect = [
        [{'events': []}],
        [{'events': [{'message': 'AccessDenied'}]}, {'events': [{'message': 'AccessDenied'}]}],
    ]
    sleep = Mock()
    destination = tmp_path / 'denied.json'
    assert phase_common.wait_for_access_denied(
        'group', 1000, str(destination), 1, 3, logs, sleep,
    ) == 2
    sleep.assert_called_once_with(1)
    assert len(json.loads(destination.read_text())['events']) == 2


def test_access_denied_polling_fails_after_bounded_attempts(tmp_path):
    logs = Mock()
    logs.get_paginator.return_value.paginate.return_value = [{'events': []}]
    with pytest.raises(ValueError, match='No AccessDenied'):
        phase_common.wait_for_access_denied(
            'group', 1000, str(tmp_path / 'denied.json'), 1, 2, logs, Mock(),
        )
