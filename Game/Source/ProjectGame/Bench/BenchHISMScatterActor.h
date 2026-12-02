// Copyright ProjectGame. All Rights Reserved.

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "BenchHISMScatterActor.generated.h"

class UHierarchicalInstancedStaticMeshComponent;
class UMaterialInterface;
class UStaticMesh;

/**
 * Phase 0 benchmark helper (RND-001 §3): deterministic HISM scatter used to build masked two-sided foliage
 * overdraw load without individual Static Mesh Actors (RND-001 §5.2 "Dense foliage MUST use HISM/PCG").
 * Each cluster places CardsPerCluster copies rotated evenly around Z (crossed multi-card look).
 * Instances are generated in the editor (Regenerate / OnConstruction) and serialized with the map.
 */
UCLASS(NotBlueprintable)
class PROJECTGAME_API ABenchHISMScatterActor : public AActor
{
	GENERATED_BODY()

public:
	ABenchHISMScatterActor();

	virtual void OnConstruction(const FTransform& Transform) override;

	/** Rebuilds all instances from the current settings (deterministic for a given Seed). */
	UFUNCTION(CallInEditor, BlueprintCallable, Category = "Bench Scatter")
	void Regenerate();

	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "Bench Scatter")
	TObjectPtr<UHierarchicalInstancedStaticMeshComponent> Instances;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter")
	TObjectPtr<UStaticMesh> Mesh;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter")
	TObjectPtr<UMaterialInterface> Material;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter", meta = (ClampMin = "0", ClampMax = "200000"))
	int32 ClusterCount = 1000;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter", meta = (ClampMin = "1", ClampMax = "8"))
	int32 CardsPerCluster = 3;

	/** Half-extent of the scatter rectangle (cm), centred on the actor. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter")
	FVector2D HalfExtent = FVector2D(3000.0, 3000.0);

	/** Rectangle (in local XY, cm) kept free of instances, e.g. roads / courtyard floor. Zero size = disabled. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter")
	FBox2D ExclusionBox = FBox2D(ForceInit);

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter")
	FVector2D ScaleRange = FVector2D(0.8, 1.3);

	/** Non-uniform base scale applied before the random scale (e.g. stretch planes into tall cards). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter")
	FVector BaseScale = FVector(1.0, 1.0, 1.0);

	/** Rotates every card so the mesh's XY plane stands upright (for /Engine/BasicShapes/Plane cards). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter")
	bool bStandUpright = true;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter")
	int32 Seed = 1337;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Bench Scatter")
	float CullDistance = 8000.f;
};
