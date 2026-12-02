// Copyright ProjectGame. All Rights Reserved.

#include "ProjectGameEditor.h"
#include "Modules/ModuleManager.h"

DEFINE_LOG_CATEGORY_STATIC(LogProjectGameEditor, Log, All);

void FProjectGameEditorModule::StartupModule()
{
	UE_LOG(LogProjectGameEditor, Log, TEXT("ProjectGameEditor module started (Phase 0 bootstrap)."));
}

void FProjectGameEditorModule::ShutdownModule()
{
}

IMPLEMENT_MODULE(FProjectGameEditorModule, ProjectGameEditor);
