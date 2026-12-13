import pytest

from trialfinder.ctgov import SnapshotClient


@pytest.fixture(scope="session")
def snapshot():
    return SnapshotClient()


@pytest.fixture
def trial(snapshot):
    """Factory: look up a snapshot trial by NCT id."""
    by_id = {t.nct_id: t for t in snapshot.trials}
    return by_id.__getitem__
