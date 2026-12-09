# Make spec-run progress visible

The workflow used a footer status that the local custom footer does not render. Keep that status for existing RPC consumers and add a below-editor progress row independent of the footer. Show a timestamped phase history in the saved conversation without adding it to model context. Update the active row at a fixed cadence from elapsed time and coarse child activity; never display private command arguments or streamed output. An input wait is not a stall. Clear the row on exit, failure, cancellation, and shutdown.

Verify with a fake-clock silence and cleanup test, a real extension/graph failure test, and isolated Pi profile discovery. Leave workflow dispatch, acceptance, and recovery unchanged.
