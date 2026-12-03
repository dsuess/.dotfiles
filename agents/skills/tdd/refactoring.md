# Refactor Candidates

After a green TDD cycle, consider these only in code changed for the requirement.
Do not broaden scope or introduce abstractions merely to satisfy this checklist.
Keep unrelated improvements as suggestions, not implementation work.

Possible simplifications:

- **Duplication** → Extract function/class
- **Long methods** → Break into private helpers (keep tests on public interface)
- **Shallow modules** → Combine or deepen
- **Feature envy** → Move logic to where data lives
- **Primitive obsession** → Introduce value objects
- **Changed code** whose complexity is unnecessary for the agreed behavior
