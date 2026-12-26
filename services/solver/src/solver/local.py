import json
import sys

from solver.handler import handler


def main() -> None:
    json.dump(handler(json.load(sys.stdin), None), sys.stdout)


if __name__ == "__main__":
    main()
