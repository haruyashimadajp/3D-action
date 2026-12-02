// Copyright ProjectGame. All Rights Reserved.

#pragma once

#include "CoreMinimal.h"
#include "Modules/ModuleInterface.h"

/** Phase 0 minimal editor module. Phase 1+ adds tag audits, damage-zone validation and NavMesh checks (TDD-001 §2.2). */
class FProjectGameEditorModule : public IModuleInterface
{
public:
	virtual void StartupModule() override;
	virtual void ShutdownModule() override;
};
