SHELL := /bin/sh

REPO := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))
JSREX ?= jsrex
RELEASE_ARGS ?=

.PHONY: all release rig install test site clean standalone

all: release

release:
	sh scripts/build-release.sh $(RELEASE_ARGS)

rig:
	sh scripts/build-release.sh --rig $(RELEASE_ARGS)

standalone:
	JSREX="$(JSREX)" sh scripts/build-standalone.sh $(RELEASE_ARGS)

install: standalone
	"$(REPO)/dist/standalone/bin/dominux" install $(RELEASE_ARGS)

test:
	sh scripts/check.sh

site:
	@if [ -f scripts/deploy-site.sh ]; then \
		sh scripts/deploy-site.sh; \
	else \
		echo "make: scripts/deploy-site.sh is not present; site deployment is owned elsewhere"; \
	fi

clean:
	rm -rf "$(REPO)/dist/release"
	$(MAKE) -C "$(REPO)/native" clean
